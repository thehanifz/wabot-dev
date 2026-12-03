const pino = require('pino');
const path = require('path');

const isProduction = process.env.NODE_ENV === 'production';
const isTest = process.env.NODE_ENV === 'test';
const logDir = path.join(__dirname, '..');

const redactConfig = {
    paths: [
        'req.headers.authorization',
        'req.headers["x-api-key"]',
        'req.headers.cookie',
        '*.apiKey',
        '*.password',
        '*.privKey',
        '*.rootKey',
    ],
    censor: '[REDACTED]',
};

let logger;
if (isTest) {
    logger = pino({ level: 'silent', redact: redactConfig });
} else if (isProduction) {
    const transport = pino.transport({
        targets: [
            {
                level: 'info',
                target: 'pino-roll',
                options: {
                    file: path.join(logDir, 'app.log'),
                    mkdir: true,
                    size: '100m',
                    frequency: 'daily',
                    limit: { count: 7 }
                }
            },
            {
                level: 'error',
                target: 'pino-roll',
                options: {
                    file: path.join(logDir, 'error.log'),
                    mkdir: true,
                    size: '100m',
                    frequency: 'daily',
                    limit: { count: 7 }
                }
            },
            {
                level: 'info',
                target: 'pino/file',
                options: { destination: 1 }
            }
        ]
    });
    logger = pino({ level: 'info', redact: redactConfig }, transport);
} else {
    const transport = pino.transport({
        target: 'pino-pretty',
        options: {
            colorize: true,
            translateTime: 'SYS:dd-mm-yyyy HH:MM:ss',
            ignore: 'pid,hostname'
        }
    });
    logger = pino({ level: 'debug', redact: redactConfig }, transport);
}

module.exports = logger;
