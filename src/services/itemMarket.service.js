const tornApiService = require('./tornApi.service');
const itemMarketRepo = require('../repositories/itemMarket.repository');
const usersRepo = require('../repositories/users.repository');
const bankService = require('./bank.service');
const bankRepo = require('../repositories/bank.repository');
const budgetRepo = require('../repositories/budget.repository');
const wealthRepo = require('../repositories/wealth.repository');
const { resolveBankRateTable } = require('./budget.service');
const {
  DEFAULT_SELL_ADVISOR_PREFS,
  sanitizeSellAdvisorPrefs,
  evaluateSellVsHold
} = require('../utils/sellAdvisor');
const {
  getItemInfo,
  hydrateItemCatalogOverlay,
  getKnownItemCategories
} = require('../config/tornItemsCatalog');

// Torn MV updates once daily (00:00 TCT cutoff, cron rolls out ~02:45–03:00 TCT).
// We target today's TCT date once past 03:15 TCT; before that, yesterday's TCT date is still current.
const MV_ROLLOVER_UTC_HOUR = 3;
const MV_ROLLOVER_UTC_MINUTE = 15;
const RETRY_BACKOFF_MS = 30 * 60 * 1000;

let catalogHydrated = false;
let lastConfirmedMvDate = null;
let lastFailureAt = 0;
let refreshInFlight = null;

function formatUtcDate(date) {
  return date.toISOString().slice(0, 10);
}

function getTargetMvDate(now = new Date()) {
  const utcMinutes = now.getUTCHours() * 60 + now.getUTCMinutes();
  const rolloverMinutes = MV_ROLLOVER_UTC_HOUR * 60 + MV_ROLLOVER_UTC_MINUTE;
  if (utcMinutes >= rolloverMinutes) {
    return formatUtcDate(now);
  }
  const yesterday = new Date(now.getTime() - 86400 * 1000);
  return formatUtcDate(yesterday);
}

function roundMoney(num) {
  return Math.round(Number(num) || 0);
}

class ItemMarketService {
  static getTargetMvDate(now = new Date()) {
    return getTargetMvDate(now);
  }

  /**
   * Hydrates the in-memory item catalog overlay from PostgreSQL once on startup.
   * Safe to call repeatedly — becomes a no-op after first successful hydration.
   */
  static async ensureCatalogLoaded(force = false) {
    if (catalogHydrated && !force) return;
    try {
      const rows = await itemMarketRepo.getAllCatalogRows();
      if (rows.length > 0) {
        hydrateItemCatalogOverlay(rows);
        let maxDate = null;
        for (const r of rows) {
          const d = itemMarketRepo.toDateOnlyString(r.mv_date);
          if (d && (!maxDate || d > maxDate)) maxDate = d;
        }
        lastConfirmedMvDate = maxDate;
      } else if (force) {
        lastConfirmedMvDate = null;
      }
      catalogHydrated = true;
    } catch (err) {
      console.error('⚠️ Failed to hydrate item catalog overlay from DB:', err.message);
    }
  }

  /**
   * Refreshes Torn's global item catalog & daily MV history STRICTLY once per day.
   * Returns immediately (0 Torn API calls, 0 DB ops) once today's target MV date is confirmed.
   *
   * @param {Array<{id?: string, apiKey: string}>} keyCandidates - ordered candidate Torn API keys
   */
  static async refreshDailyMvIfNeeded(keyCandidates = []) {
    const targetDate = getTargetMvDate();

    // Fast path: already confirmed up-to-date in memory for this TCT day
    if (lastConfirmedMvDate && lastConfirmedMvDate >= targetDate) {
      return { status: 'fresh', mv_date: lastConfirmedMvDate, fetched: false };
    }

    // Backoff after a failed attempt so 15-min auto-syncs don't hammer Torn API
    if (lastFailureAt && Date.now() - lastFailureAt < RETRY_BACKOFF_MS) {
      return { status: 'backoff', mv_date: lastConfirmedMvDate, fetched: false };
    }

    if (refreshInFlight) {
      return refreshInFlight;
    }

    refreshInFlight = (async () => {
      try {
        const meta = await itemMarketRepo.getLatestMvMeta();
        if (meta.total_items > 0 && meta.latest_mv_date && meta.latest_mv_date >= targetDate) {
          lastConfirmedMvDate = meta.latest_mv_date;
          if (!catalogHydrated) {
            await this.ensureCatalogLoaded(true);
          }
          return { status: 'fresh', mv_date: meta.latest_mv_date, fetched: false };
        }

        // Collect valid candidate keys
        const candidates = [];
        for (const c of keyCandidates) {
          const key = typeof c === 'string' ? c : c?.apiKey;
          if (
            key &&
            key !== 'DEMO_KEY_REPLACE_WITH_YOUR_KEY' &&
            key !== 'YOUR_TORN_FULL_ACCESS_KEY'
          ) {
            candidates.push({ id: c?.id || 'global', apiKey: key });
          }
        }

        if (candidates.length === 0) {
          return { status: 'skipped', reason: 'no_api_key', fetched: false };
        }

        let catalogItems = [];
        let lastErr = null;
        for (const cand of candidates) {
          try {
            catalogItems = await tornApiService.fetchGlobalItemCatalog(cand.apiKey, cand.id);
            if (catalogItems.length >= 100) break;
          } catch (err) {
            lastErr = err;
            console.warn(`⚠️ Daily MV fetch failed with key scope ${cand.id}: ${err.message}`);
          }
        }

        if (catalogItems.length < 100) {
          lastFailureAt = Date.now();
          throw lastErr || new Error('Torn returned fewer than 100 items');
        }

        const { catalogCount, historyCount } = await itemMarketRepo.upsertGlobalCatalogAndHistory(
          catalogItems,
          targetDate
        );

        // Reload in-memory overlay so zero_mv_since and fresh MVs are reflected everywhere
        await this.ensureCatalogLoaded(true);
        lastConfirmedMvDate = targetDate;
        lastFailureAt = 0;

        console.log(
          `📦 [Daily MV Sync] Updated ${catalogCount} items (${historyCount} non-zero history rows) for ${targetDate} TCT`
        );

        return {
          status: 'updated',
          mv_date: targetDate,
          catalog_count: catalogCount,
          history_count: historyCount,
          fetched: true
        };
      } finally {
        refreshInFlight = null;
      }
    })();

    return refreshInFlight;
  }

  /**
   * Fetches the user's live held inventory from Torn API v2 `/v2/user/inventory`
   * and caches it in `user_inventory_snapshots`. Also triggers daily MV refresh only if stale.
   */
  static async refreshUserInventory(userId) {
    const apiKey = await usersRepo.getDecryptedTornApiKey(userId);
    if (!apiKey || apiKey === 'DEMO_KEY_REPLACE_WITH_YOUR_KEY' || apiKey === 'YOUR_TORN_FULL_ACCESS_KEY') {
      const err = new Error('No Torn API Key configured. Add your Torn API Key in Settings to load live inventory.');
      err.statusCode = 400;
      throw err;
    }

    await this.ensureCatalogLoaded();

    // Ensure global catalog is initialized/current (strictly 0 calls if already fresh today)
    await this.refreshDailyMvIfNeeded([{ id: userId, apiKey }]).catch((mvErr) => {
      console.warn('⚠️ Non-fatal daily MV refresh failure during inventory refresh:', mvErr.message);
    });

    const categories = getKnownItemCategories();
    const fetched = await tornApiService.fetchUserInventory(apiKey, userId, categories);

    await itemMarketRepo.upsertUserInventorySnapshot(userId, {
      items: fetched.items,
      categoriesFetched: fetched.categories_fetched,
      fetchedAt: fetched.fetched_at
    });

    return this.getInventoryOverview(userId);
  }

  /**
   * Returns complete Inventory & Sell Calculator overview for a user, combining:
   * - cached live inventory snapshot
   * - global daily MV catalog (with auto-lock for untradeable items)
   * - per-user manual partial/full locks
   * - per-user saved calculator settings
   */
  static async getInventoryOverview(userId) {
    await this.ensureCatalogLoaded();

    const [snapshot, locksMap, settings, mvMeta, activeBank, budgetSettings, bankHistory, latestWealth] = await Promise.all([
      itemMarketRepo.getUserInventorySnapshot(userId),
      itemMarketRepo.getUserInventoryLocks(userId),
      itemMarketRepo.getUserInventorySettings(userId),
      itemMarketRepo.getLatestMvMeta(),
      bankService.getActiveInvestment(userId).catch(() => null),
      budgetRepo.getSettings(userId).catch(() => null),
      bankRepo.getInvestmentHistory(userId, 5).catch(() => []),
      wealthRepo.getLatestSnapshot(userId).catch(() => null)
    ]);

    const rateTable = resolveBankRateTable({
      settings: budgetSettings,
      activeBank,
      bankHistory
    });

    const termsWithWeekly = {};
    for (const [k, t] of Object.entries(rateTable.terms || {})) {
      const weeklyRatePct = (Number(t.effective_apr_pct) || 0) * (7 / 365);
      termsWithWeekly[k] = {
        ...t,
        weekly_rate_pct: Math.round(weeklyRatePct * 10000) / 10000
      };
    }

    const maturityTs = activeBank ? (parseInt(activeBank.maturity_timestamp, 10) || null) : null;
    const remainingSec = activeBank ? Math.max(0, Number(activeBank.remaining_seconds) || 0) : 0;
    const daysUntilMaturity = remainingSec / 86400;
    const weeksUntilMaturity = remainingSec / 604800;
    const snapshotCityBank = Math.max(0, Number(latestWealth?.city_bank) || 0);
    const currentBankBalance = activeBank
      ? Math.max(0, Number(activeBank.total_at_maturity) || Number(activeBank.principal) || 0)
      : snapshotCityBank;
    const bankCap = Math.max(2000000000, Number(rateTable.bank_cap) || 2000000000);
    const bankHeadroom = Math.max(0, roundMoney(bankCap - currentBankBalance));

    const bankContext = {
      has_active_investment: Boolean(activeBank),
      principal: activeBank ? roundMoney(activeBank.principal) : 0,
      current_balance: roundMoney(currentBankBalance),
      total_at_maturity: activeBank ? roundMoney(activeBank.total_at_maturity) : 0,
      active_term_days: activeBank ? (parseInt(activeBank.duration_days, 10) || 7) : null,
      active_term_key: rateTable.active_term_key || '1w',
      active_interest_rate_pct: activeBank ? Number(activeBank.interest_rate) || 0 : null,
      maturity_timestamp: maturityTs,
      remaining_seconds: remainingSec,
      days_until_maturity: Math.round(daysUntilMaturity * 100) / 100,
      weeks_until_maturity: Math.round(weeksUntilMaturity * 10000) / 10000,
      bank_cap: roundMoney(bankCap),
      bank_headroom: bankHeadroom,
      is_at_bank_cap: currentBankBalance >= bankCap,
      bank_merits: rateTable.bank_merits,
      has_tci_stock: rateTable.has_tci_stock,
      preferred_term: budgetSettings?.bank_term_preference || 'auto',
      rate_source: rateTable.primary_source,
      rates_updated_at: rateTable.rates_updated_at,
      terms: termsWithWeekly
    };

    const sellAdvisorPrefs = sanitizeSellAdvisorPrefs(settings?.sell_advisor_prefs, DEFAULT_SELL_ADVISOR_PREFS);

    const rawItems = Array.isArray(snapshot?.items_payload) ? snapshot.items_payload : [];
    const heldIds = rawItems
      .filter((r) => (parseInt(r.qty, 10) || 0) > 0)
      .map((r) => parseInt(r.item_id, 10))
      .filter((id) => Number.isFinite(id) && id > 0);
    const refMvDate = mvMeta.latest_mv_date || getTargetMvDate();
    const mvChangesMap = (heldIds.length > 0 && itemMarketRepo.getBatchMvChanges)
      ? await itemMarketRepo.getBatchMvChanges(heldIds, refMvDate).catch(() => new Map())
      : new Map();

    const items = [];
    const categoryStats = new Map();

    let totalValue = 0;
    let lockedValue = 0;
    let liquidatableValue = 0;
    let totalQty = 0;
    let lockedQtyTotal = 0;
    let sellableQtyTotal = 0;
    let lockedUnique = 0;
    let sellableUnique = 0;
    let untradeableCount = 0;

    for (const raw of rawItems) {
      const itemId = parseInt(raw.item_id, 10);
      const heldQty = Math.max(0, parseInt(raw.qty, 10) || 0);
      if (!Number.isFinite(itemId) || itemId <= 0 || heldQty <= 0) continue;

      const info = getItemInfo(itemId);
      const name = (info.name && !info.name.startsWith('Item #')) ? info.name : (raw.name || info.name);
      const category = (info.type && info.type !== 'Other') ? info.type : (raw.category || info.type || 'Other');
      const unitMv = Math.max(0, roundMoney(info.market_value));
      const isTradeable = info.is_tradeable !== false;
      const factionOwnedQty = Math.min(heldQty, Math.max(0, parseInt(raw.faction_owned_qty, 10) || 0));
      const manualLockedQty = Math.max(0, parseInt(locksMap[itemId], 10) || 0);

      // Auto-lock untradeable items and faction-owned armory items; otherwise clamp manual lock to held qty
      const effectiveLockedQty = isTradeable
        ? Math.min(heldQty, Math.max(manualLockedQty, factionOwnedQty))
        : heldQty;
      const sellableQty = Math.max(0, heldQty - effectiveLockedQty);

      let lockReason = 'none';
      if (!isTradeable) {
        lockReason = 'untradeable';
        untradeableCount++;
      } else if (factionOwnedQty > 0 && factionOwnedQty >= manualLockedQty) {
        lockReason = 'faction_owned';
      } else if (effectiveLockedQty > 0) {
        lockReason = 'manual';
      }

      const itemTotalValue = heldQty * unitMv;
      const itemLockedValue = effectiveLockedQty * unitMv;
      const itemLiquidatableValue = sellableQty * unitMv;

      totalValue += itemTotalValue;
      lockedValue += itemLockedValue;
      liquidatableValue += itemLiquidatableValue;

      totalQty += heldQty;
      lockedQtyTotal += effectiveLockedQty;
      sellableQtyTotal += sellableQty;

      if (effectiveLockedQty > 0) lockedUnique++;
      if (sellableQty > 0) sellableUnique++;

      const catEntry = categoryStats.get(category) || {
        category,
        count: 0,
        held_qty: 0,
        total_value: 0,
        liquidatable_value: 0,
        locked_value: 0
      };
      catEntry.count += 1;
      catEntry.held_qty += heldQty;
      catEntry.total_value += itemTotalValue;
      catEntry.liquidatable_value += itemLiquidatableValue;
      catEntry.locked_value += itemLockedValue;
      categoryStats.set(category, catEntry);

      const mvHist = mvChangesMap.get(itemId);
      const mv7dAgo = mvHist?.mv_7d > 0 ? mvHist.mv_7d : null;
      const mv30dAgo = mvHist?.mv_30d > 0 ? mvHist.mv_30d : null;
      const mvChange7dPct = (unitMv > 0 && mv7dAgo !== null)
        ? Math.round(((unitMv - mv7dAgo) / mv7dAgo) * 1000) / 10
        : null;
      const mvChange30dPct = (unitMv > 0 && mv30dAgo !== null)
        ? Math.round(((unitMv - mv30dAgo) / mv30dAgo) * 1000) / 10
        : null;

      const baseItem = {
        item_id: itemId,
        name,
        category,
        market_value: unitMv,
        buy_price: Math.max(0, roundMoney(info.buy_price)),
        sell_price: Math.max(0, roundMoney(info.sell_price)),
        is_tradeable: isTradeable,
        zero_mv_since: info.zero_mv_since || null,
        mv_date: info.mv_date || mvMeta.latest_mv_date || null,
        mv_7d_ago: mv7dAgo,
        mv_7d_date: mvHist?.date_7d || null,
        mv_change_7d_pct: mvChange7dPct,
        mv_30d_ago: mv30dAgo,
        mv_30d_date: mvHist?.date_30d || null,
        mv_change_30d_pct: mvChange30dPct,
        mv_30d_median: mvHist?.mv_30d_median > 0 ? Math.round(mvHist.mv_30d_median) : null,
        mv_30d_high: mvHist?.mv_30d_high > 0 ? Math.round(mvHist.mv_30d_high) : null,
        mv_30d_high_date: mvHist?.date_30d_high || null,
        mv_30d_low: mvHist?.mv_30d_low > 0 ? Math.round(mvHist.mv_30d_low) : null,
        mv_pre_dip_median: mvHist?.mv_pre_dip_median > 0 ? Math.round(mvHist.mv_pre_dip_median) : null,
        mv_history_days: Number(mvHist?.mv_history_days) || 0,
        held_qty: heldQty,
        equipped_qty: Math.max(0, parseInt(raw.equipped_qty, 10) || 0),
        faction_owned_qty: factionOwnedQty,
        manual_locked_qty: manualLockedQty,
        effective_locked_qty: effectiveLockedQty,
        sellable_qty: sellableQty,
        lock_reason: lockReason,
        total_value: itemTotalValue,
        locked_value: itemLockedValue,
        liquidatable_value: itemLiquidatableValue
      };

      const sellAdvice = evaluateSellVsHold({
        item: baseItem,
        bankContext,
        prefs: sellAdvisorPrefs,
        defaultTradePct: settings?.default_trade_pct ?? 98,
        marketFeePct: settings?.market_fee_pct ?? 5,
        categoryTradePcts: settings?.category_trade_pcts || {}
      });

      items.push({
        ...baseItem,
        sell_advice: sellAdvice
      });
    }

    items.sort((a, b) => b.total_value - a.total_value || a.name.localeCompare(b.name));

    const categories = Array.from(categoryStats.values()).sort(
      (a, b) => b.total_value - a.total_value || a.category.localeCompare(b.category)
    );

    return {
      summary: {
        total_value: totalValue,
        locked_value: lockedValue,
        liquidatable_value: liquidatableValue,
        total_unique: items.length,
        total_qty: totalQty,
        locked_unique: lockedUnique,
        locked_qty: lockedQtyTotal,
        sellable_unique: sellableUnique,
        sellable_qty: sellableQtyTotal,
        untradeable_count: untradeableCount
      },
      mv_meta: {
        mv_date: mvMeta.latest_mv_date,
        earliest_history_date: mvMeta.earliest_history_date || null,
        updated_at: mvMeta.updated_at,
        total_catalog_items: mvMeta.total_items,
        non_zero_mv_items: mvMeta.non_zero_items,
        untradeable_catalog_items: mvMeta.untradeable_items,
        target_mv_date: getTargetMvDate()
      },
      bank_context: bankContext,
      inventory_meta: {
        has_snapshot: Boolean(snapshot),
        fetched_at: snapshot ? Number(snapshot.fetched_at) || null : null,
        categories_fetched: snapshot ? Number(snapshot.categories_fetched) || 0 : 0,
        total_unique: items.length
      },
      settings: {
        ...settings,
        sell_advisor_prefs: sellAdvisorPrefs
      },
      categories,
      items
    };
  }

  static async updateItemLock(userId, itemId, lockedQty) {
    await this.ensureCatalogLoaded();
    const info = getItemInfo(itemId);
    if (info && info.is_tradeable === false) {
      const err = new Error('This item is marked Untradeable by Torn and is automatically locked.');
      err.statusCode = 400;
      throw err;
    }
    await itemMarketRepo.setUserInventoryLock(userId, itemId, lockedQty);
    return this.getInventoryOverview(userId);
  }

  static async updateSettings(userId, patch) {
    const settings = await itemMarketRepo.upsertUserInventorySettings(userId, patch);
    return settings;
  }

  static async getItemPriceHistory(itemId, days = 90) {
    await this.ensureCatalogLoaded();
    const pid = parseInt(itemId, 10);
    if (!Number.isFinite(pid) || pid <= 0) {
      const err = new Error('Invalid item ID');
      err.statusCode = 400;
      throw err;
    }
    const safeDays = Math.min(730, Math.max(1, parseInt(days, 10) || 90));
    const info = getItemInfo(pid);
    const refDate = info.mv_date || getTargetMvDate();
    const history = await itemMarketRepo.getItemPriceHistory(pid, safeDays, refDate);

    let stats = null;
    if (history.length > 0) {
      let high = -Infinity;
      let low = Infinity;
      let highDate = history[0].price_date;
      let lowDate = history[0].price_date;
      let sum = 0;

      for (const pt of history) {
        const v = pt.market_value;
        if (v > high) {
          high = v;
          highDate = pt.price_date;
        }
        if (v < low) {
          low = v;
          lowDate = pt.price_date;
        }
        sum += v;
      }

      const first = history[0].market_value;
      const latest = history[history.length - 1].market_value;
      const changeAbs = latest - first;
      const changePct = first > 0 ? Math.round(((latest - first) / first) * 1000) / 10 : null;

      stats = {
        points: history.length,
        first,
        first_date: history[0].price_date,
        latest,
        latest_date: history[history.length - 1].price_date,
        high,
        high_date: highDate,
        low,
        low_date: lowDate,
        avg: Math.round(sum / history.length),
        change_abs: changeAbs,
        change_pct: changePct
      };
    }

    return {
      item_id: pid,
      name: info.name,
      category: info.type,
      current_mv: Math.max(0, roundMoney(info.market_value)),
      is_tradeable: info.is_tradeable !== false,
      zero_mv_since: info.zero_mv_since || null,
      days: safeDays,
      stats,
      history
    };
  }
}

module.exports = ItemMarketService;
