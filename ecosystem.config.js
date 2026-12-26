module.exports = {
  apps: [{
    name: 'email-proxy',
    script: 'index.js',
    cwd: '/home/namodev/email-proxy',
    instances: 1,
    exec_mode: 'fork',
    watch: false,
    max_memory_restart: '400M',
    env: {
      NODE_ENV: 'production',
      PORT: 3025,
      UV_THREADPOOL_SIZE: 8,
      // За nginx слушаем только локальный интерфейс — наружу не торчим
      BIND_HOST: '127.0.0.1',
      // PROXY_SECRET приложение читает из .env рядом с index.js
    }
  }]
};
