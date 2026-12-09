const transfersRepo = require('../repositories/transfers.repository');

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
  static async getTransfersOverview(userId) {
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
      by_player: byPlayer,
      transfers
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
