const transfersRepo = require('../repositories/transfers.repository');
const { paginateArray, DEFAULT_LIMIT } = require('../utils/pagination');

function parsePayload(raw) {
  if (!raw) return {};
  if (typeof raw === 'string') {
    try {
      return JSON.parse(raw);
    } catch {
      return {};
    }
  }
  return raw;
}

class TransfersService {
  /**
   * Builds per-player and chronological views of direct non-trade player-to-player cash transfers.
   */
  static async getTransfersOverview(
    userId,
    { page = 1, limit = DEFAULT_LIMIT, view = 'transfers', filter = 'all', playerKey = null, search = '' } = {}
  ) {
    const rows = await transfersRepo.getPlayerTransferLogs(userId);

    const parsedRows = [];
    const playerIds = [];

    for (const row of rows) {
      const data = parsePayload(row.data_payload);
      const code = parseInt(row.log_code, 10) || 0;
      const titleLower = (row.title || '').toLowerCase();

      const isOutgoing = code === 4800 || titleLower === 'money send';
      const isIncoming = code === 4810 || titleLower === 'money receive';
      if (!isOutgoing && !isIncoming) continue;

      const amount = parseFloat(data.money ?? data.amount ?? 0) || 0;
      if (amount <= 0) continue;

      const rawPartyId = isOutgoing ? data.receiver : data.sender;
      const parsedId = rawPartyId !== undefined && rawPartyId !== null ? parseInt(rawPartyId, 10) : 0;
      const playerId = parsedId > 0 ? parsedId : null;
      if (playerId) playerIds.push(playerId);

      const isAnonymous = Boolean(data.anonymous) || (isIncoming && !playerId);
      const tornMessage = String(data.message || '').trim();
      const comment = String(row.comment || '').trim();

      parsedRows.push({
        log_id: row.log_id,
        timestamp: parseInt(row.timestamp, 10) || 0,
        log_code: code || (isOutgoing ? 4800 : 4810),
        title: row.title || (isOutgoing ? 'Money send' : 'Money receive'),
        direction: isOutgoing ? 'sent' : 'received',
        amount,
        player_id: playerId,
        is_anonymous: isAnonymous,
        send_method: isAnonymous ? 'anonymous' : 'direct',
        send_method_label: isAnonymous ? 'Anonymous Cash' : 'Direct Cash',
        torn_message: tornMessage,
        comment,
        comment_updated_at: row.comment_updated_at || null
      });
    }

    const nameMap = await transfersRepo.getKnownPlayerNames(userId, playerIds);

    const playerMap = new Map();
    const transfers = [];

    let totalSent = 0;
    let totalReceived = 0;
    let sentCount = 0;
    let receivedCount = 0;
    let anonymousCount = 0;
    let commentedCount = 0;

    for (const item of parsedRows) {
      const resolvedName = item.player_id
        ? (nameMap.get(item.player_id) || `Player [${item.player_id}]`)
        : 'Anonymous Sender';

      const transfer = {
        ...item,
        player_name: resolvedName
      };
      transfers.push(transfer);

      if (item.direction === 'sent') {
        totalSent += item.amount;
        sentCount += 1;
      } else {
        totalReceived += item.amount;
        receivedCount += 1;
      }
      if (item.is_anonymous) anonymousCount += 1;
      if (item.comment) commentedCount += 1;

      const playerKey = item.player_id ? String(item.player_id) : 'anonymous';
      if (!playerMap.has(playerKey)) {
        playerMap.set(playerKey, {
          player_key: playerKey,
          player_id: item.player_id,
          player_name: resolvedName,
          sent_amount: 0,
          sent_count: 0,
          received_amount: 0,
          received_count: 0,
          net_amount: 0,
          total_volume: 0,
          methods_used: new Set(),
          commented_count: 0,
          last_timestamp: 0,
          last_direction: item.direction
        });
      }

      const agg = playerMap.get(playerKey);
      if (item.direction === 'sent') {
        agg.sent_amount += item.amount;
        agg.sent_count += 1;
      } else {
        agg.received_amount += item.amount;
        agg.received_count += 1;
      }
      agg.total_volume += item.amount;
      agg.net_amount = agg.received_amount - agg.sent_amount;
      agg.methods_used.add(item.send_method);
      if (item.comment) agg.commented_count += 1;
      if (item.timestamp >= agg.last_timestamp) {
        agg.last_timestamp = item.timestamp;
        agg.last_direction = item.direction;
      }
    }

    const byPlayer = Array.from(playerMap.values())
      .map((p) => ({
        ...p,
        methods_used: Array.from(p.methods_used)
      }))
      .sort((a, b) => b.total_volume - a.total_volume || b.last_timestamp - a.last_timestamp);

    const activeView = view === 'players' ? 'players' : 'transfers';
    const activeFilter = String(filter || 'all').toLowerCase();
    const selectedKey = playerKey ? String(playerKey).trim() : null;
    const q = String(search || '').trim().toLowerCase();

    const selectedPlayerObj = selectedKey
      ? byPlayer.find((p) => p.player_key === selectedKey) || null
      : null;

    const filteredTransfers = transfers.filter((tx) => {
      if (selectedKey) {
        const key = tx.player_id ? String(tx.player_id) : 'anonymous';
        if (key !== selectedKey) return false;
      }
      if (activeFilter === 'sent' && tx.direction !== 'sent') return false;
      if (activeFilter === 'received' && tx.direction !== 'received') return false;
      if (activeFilter === 'anonymous' && !tx.is_anonymous) return false;
      if (activeFilter === 'commented' && !tx.comment) return false;

      if (!q) return true;
      return (
        (tx.player_name || '').toLowerCase().includes(q) ||
        String(tx.player_id || '').includes(q) ||
        (tx.torn_message || '').toLowerCase().includes(q) ||
        (tx.comment || '').toLowerCase().includes(q) ||
        (tx.send_method_label || '').toLowerCase().includes(q)
      );
    });

    const filteredPlayers = byPlayer.filter((p) => {
      if (activeFilter === 'sent' && p.sent_count === 0) return false;
      if (activeFilter === 'received' && p.received_count === 0) return false;
      if (activeFilter === 'anonymous' && !(p.methods_used || []).includes('anonymous')) return false;
      if (activeFilter === 'commented' && (p.commented_count || 0) === 0) return false;

      if (!q) return true;
      return (
        (p.player_name || '').toLowerCase().includes(q) ||
        String(p.player_id || '').includes(q)
      );
    });

    const filteredTotals = filteredTransfers.reduce(
      (acc, tx) => {
        if (tx.direction === 'sent') acc.sent += tx.amount;
        else acc.received += tx.amount;
        return acc;
      },
      { sent: 0, received: 0 }
    );

    const targetList = activeView === 'players' ? filteredPlayers : filteredTransfers;
    const paged = paginateArray(targetList, page, limit);

    return {
      summary: {
        total_sent: totalSent,
        total_received: totalReceived,
        net_flow: totalReceived - totalSent,
        sent_count: sentCount,
        received_count: receivedCount,
        total_count: transfers.length,
        unique_players: byPlayer.filter((p) => p.player_id !== null).length,
        anonymous_count: anonymousCount,
        commented_count: commentedCount
      },
      counts: {
        transfers: transfers.length,
        players: byPlayer.length
      },
      selected_player: selectedPlayerObj
        ? { player_key: selectedPlayerObj.player_key, player_name: selectedPlayerObj.player_name }
        : selectedKey
        ? { player_key: selectedKey, player_name: `Player [${selectedKey}]` }
        : null,
      filtered_totals: filteredTotals,
      view: activeView,
      items: paged.items,
      pagination: paged.pagination
    };
  }

  static async updateComment(userId, logId, comment) {
    if (!logId || !String(logId).trim()) {
      const err = new Error('logId is required.');
      err.statusCode = 400;
      throw err;
    }
    return transfersRepo.upsertTransferComment(userId, String(logId).trim(), comment);
  }
}

module.exports = TransfersService;
