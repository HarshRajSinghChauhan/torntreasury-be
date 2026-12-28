const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const morgan = require('morgan');
const env = require('./src/config/env');
const errorHandler = require('./src/middlewares/errorHandler');
const apiRoutes = require('./src/routes');
const syncService = require('./src/services/sync.service');
const itemMarketService = require('./src/services/itemMarket.service');

const app = express();

// Security and utility middlewares
app.use(helmet({
  crossOriginResourcePolicy: { policy: "cross-origin" }
}));
app.use(cors({
  origin: '*', // Allows access from Next.js local and deployed Vercel frontend
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'x-api-secret']
}));
app.use(express.json());
app.use(morgan('dev'));

// Root and Health check endpoints (exempt from auth, essential for Render/Uptime/Cron pings)
app.get(['/', '/health'], (req, res) => {
  res.status(200).json({
    status: 'healthy',
    service: 'TornTreasury Backend',
    timestamp: Math.floor(Date.now() / 1000)
  });
});

// API routes (route-level JWT auth & sync secret enforced inside apiRoutes)
app.use('/api', apiRoutes);

// 404 handler for unknown routes
app.use((req, res) => {
  res.status(404).json({
    success: false,
    error: `Route not found: ${req.method} ${req.originalUrl}`
  });
});

// Centralized error handler
app.use(errorHandler);

const PORT = env.PORT;
if (process.env.NODE_ENV !== 'test') {
  app.listen(PORT, () => {
    console.log(`===============================================`);
    console.log(`🚀 TornTreasury Backend running on port ${PORT}`);
    console.log(`🔒 Authentication: Multi-user JWT Bearer Auth enforced`);
    console.log(`📡 Healthcheck: http://localhost:${PORT}/health`);

    // Hydrate global daily MV overlay from PostgreSQL so getItemInfo() uses fresh prices immediately
    itemMarketService.ensureCatalogLoaded().catch((err) => {
      console.error('⚠️ Initial catalog hydration error:', err.message);
    });

    // Automatic background sync scheduler (runs every 15 minutes by default)
    if (env.AUTO_SYNC_MINUTES > 0) {
      const intervalMs = env.AUTO_SYNC_MINUTES * 60 * 1000;
      console.log(`⏱️ Auto-Sync: Active (pulls Torn City data every ${env.AUTO_SYNC_MINUTES} mins)`);
      setInterval(async () => {
        try {
          console.log(`⏰ [Auto-Sync] Triggering scheduled ${env.AUTO_SYNC_MINUTES}-minute sync...`);
          await syncService.syncAll();
        } catch (err) {
          console.error('❌ [Auto-Sync] Error during background sync:', err.message);
        }
      }, intervalMs);
    } else {
      console.log(`⏱️ Auto-Sync: Disabled (manual and external cron sync only)`);
    }

    console.log(`===============================================`);
  });
}

module.exports = app;
