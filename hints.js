'use strict';

// Понятные подсказки к типичным ошибкам почтовых серверов.
// Порядок важен: частные случаи раньше общих ('connection timeout' содержит 'connect').

const has = (text, ...parts) => parts.some((part) => text.includes(part));

const describe = (err) => [err.code, err.message, err.response, err.responseText]
  .filter((item) => typeof item === 'string').join(' ').toLowerCase();

function connectionHint(text, protocol) {
  if (has(text, 'enotfound', 'eai_again', 'getaddrinfo')) {
    return `${protocol}-хост не найден. Проверьте правильность адреса сервера.`;
  }
  if (has(text, 'certificate', 'self-signed', 'self signed', 'altname', 'cert_')) {
    return 'Сертификат сервера не прошёл проверку. Проверьте адрес хоста. Если это ваш корпоративный сервер с самоподписанным сертификатом, администратор прокси может добавить его в INSECURE_TLS_HOSTS.';
  }
  if (has(text, 'starttls', 'etls', 'wrong version number')) {
    return `Сервер не поддерживает шифрование на этом порту. Попробуйте порт ${protocol === 'SMTP' ? '465 или 587' : '993'}.`;
  }
  if (has(text, 'timeout', 'timed out', 'etimedout', 'greeting never received')) {
    return 'Превышено время ожидания. Проверьте хост и порт, возможно сервер недоступен.';
  }
  if (has(text, 'econn', 'ehostunreach', 'enetunreach', 'connect', 'closed')) {
    return `Не удалось подключиться к ${protocol}-серверу. Проверьте хост и порт.`;
  }
  return null;
}

function smtpHint(err) {
  const text = describe(err);
  if (has(text, 'application-specific', 'invalidsecondfactor', '534')) {
    return 'Gmail требует пароль приложения. Перейдите: myaccount.google.com → Безопасность → Двухэтапная аутентификация → Пароли приложений. Обычный пароль Gmail не работает.';
  }
  if (has(text, 'eauth', 'invalid login', 'authentication', '535')) {
    return 'Неверный логин или пароль. Для Gmail используйте пароль приложения (не основной пароль). Для Яндекса включите "Пароли приложений" в настройках безопасности.';
  }
  if (has(text, 'relay')) {
    return 'Сервер запрещает relay. Убедитесь что логин и пароль правильные и ящик разрешает SMTP-отправку.';
  }
  return connectionHint(text, 'SMTP');
}

function imapHint(err) {
  const text = describe(err);
  if (err.authenticationFailed || has(text, 'invalid credentials', 'authenticationfailed')) {
    return 'Неверный логин или пароль. Для Gmail используйте пароль приложения (App Password). Для Яндекса включите "Пароли приложений" и доступ по IMAP.';
  }
  return connectionHint(text, 'IMAP');
}

module.exports = { smtpHint, imapHint };
