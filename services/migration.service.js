// services/migration.service.js — menjalankan migrasi database tertunda saat boot.
//
// Migrasi adalah satu-satunya sumber kebenaran skema (menggantikan
// sequelize.sync({ alter: true })). Dijalankan lewat Umzug secara programmatic,
// dengan tabel pelacakan SequelizeMeta yang sama dengan sequelize-cli, sehingga
// `npm run db:migrate` (CLI) dan auto-run saat boot selalu konsisten.
//
// Migrasi ditulis gaya sequelize-cli: up(queryInterface, Sequelize).
// Umzug v3 memanggil fungsi migrasi dengan satu objek, jadi dibungkus di sini.
'use strict';

const path = require('path');
const Sequelize = require('sequelize');
const { Umzug, SequelizeStorage } = require('umzug');
const logger = require('../config/logger');

const runMigrations = async (sequelize) => {
    const umzug = new Umzug({
        migrations: {
            glob: path.join(__dirname, '..', 'migrations', '*.js'),
            resolve: ({ name, path: migrationPath, context }) => {
                const migration = require(migrationPath);
                return {
                    name,
                    up: async () => migration.up(context, Sequelize),
                    down: async () => migration.down(context, Sequelize),
                };
            },
        },
        context: sequelize.getQueryInterface(),
        storage: new SequelizeStorage({ sequelize }),
        logger: {
            info: (msg) => logger.info(`[migrasi] ${msg}`),
            warn: (msg) => logger.warn(`[migrasi] ${msg}`),
            error: (msg) => logger.error(`[migrasi] ${msg}`),
            debug: () => {},
        },
    });

    const pending = await umzug.pending();
    if (pending.length > 0) {
        logger.info(`[migrasi] ${pending.length} migrasi tertunda: ${pending.map((m) => m.name).join(', ')}`);
    }

    const executed = await umzug.up();

    if (executed.length > 0) {
        logger.info(`[migrasi] ${executed.length} migrasi diterapkan: ${executed.map((m) => m.name).join(', ')}`);
    } else {
        logger.info('[migrasi] Tidak ada migrasi tertunda — skema sudah terbaru.');
    }

    return executed;
};

module.exports = { runMigrations };
