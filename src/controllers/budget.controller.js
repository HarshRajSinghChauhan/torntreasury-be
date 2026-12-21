const budgetService = require('../services/budget.service');

async function getOverview(req, res, next) {
  try {
    const data = await budgetService.getOverview(req.user.id);
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

async function updateSettings(req, res, next) {
  try {
    const data = await budgetService.updateSettings(req.user.id, req.body || {});
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

async function addItem(req, res, next) {
  try {
    const data = await budgetService.addItem(req.user.id, req.body || {});
    res.status(201).json({ success: true, data });
  } catch (err) {
    if (err.message === 'Item label is required') {
      return res.status(400).json({ success: false, error: err.message });
    }
    next(err);
  }
}

async function updateItem(req, res, next) {
  try {
    const id = parseInt(req.params.id, 10);
    if (!id || id <= 0) {
      return res.status(400).json({ success: false, error: 'Invalid budget item id' });
    }
    const data = await budgetService.updateItem(req.user.id, id, req.body || {});
    res.json({ success: true, data });
  } catch (err) {
    if (err.status === 404) {
      return res.status(404).json({ success: false, error: err.message });
    }
    next(err);
  }
}

async function deleteItem(req, res, next) {
  try {
    const id = parseInt(req.params.id, 10);
    if (!id || id <= 0) {
      return res.status(400).json({ success: false, error: 'Invalid budget item id' });
    }
    const data = await budgetService.deleteItem(req.user.id, id);
    res.json({ success: true, data });
  } catch (err) {
    if (err.status === 404) {
      return res.status(404).json({ success: false, error: err.message });
    }
    next(err);
  }
}

async function refreshRates(req, res, next) {
  try {
    const data = await budgetService.refreshBankRates(req.user.id);
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

module.exports = {
  getOverview,
  updateSettings,
  addItem,
  updateItem,
  deleteItem,
  refreshRates
};
