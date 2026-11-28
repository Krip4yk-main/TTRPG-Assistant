import { existsSync } from 'node:fs';

/**
 * Локальний `.env` — побічним ефектом імпорту. Точки входу імпортують цей модуль ПЕРШИМ:
 * ES-модулі виконуються в порядку імпортів, тож логер (рівень, DEPLOY_ENV) уже бачить значення з `.env`.
 */
if (existsSync('.env')) process.loadEnvFile('.env');
