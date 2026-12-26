# Namo Email Proxy

Stateless SMTP-relay + IMAP-reader для Namo Space CRM.

Отправка и приём почты CRM (Cloudflare Workers) идут через этот маленький
Node-сервис, который говорит по SMTP и IMAP. Он **не хранит**
никаких данных: CRM передаёт логин/пароль/хост в теле каждого запроса, сервис
делает подключение и сразу его закрывает.

## Эндпоинты

Все защищены заголовком `x-proxy-secret` (значение = `PROXY_SECRET`).

| Метод | Путь          | Назначение                          |
|-------|---------------|-------------------------------------|
| GET   | `/health`     | Healthcheck (без авторизации)       |
| POST  | `/api/verify` | Проверить SMTP-подключение          |
| POST  | `/api/send`   | Отправить письмо                    |
| POST  | `/api/inbox`  | Получить входящие через IMAP        |

### `/api/verify`
```json
{ "smtpConfig": { "host": "smtp.yandex.ru", "port": 465, "user": "a@b.ru", "pass": "***" } }
```

### `/api/send`
```json
{
  "smtpConfig": { "host": "smtp.yandex.ru", "port": 465, "user": "a@b.ru", "pass": "***", "from": "a@b.ru", "fromName": "Имя" },
  "to": "client@x.ru", "cc": ["boss@x.ru"], "bcc": "archive@b.ru",
  "subject": "Тема", "html": "<b>Привет</b>", "text": "Привет", "replyTo": "a@b.ru",
  "attachments": [{ "filename": "invoice.pdf", "content": "<base64>", "contentType": "application/pdf" }]
}
```
`to`, `cc`, `bcc` — строка или массив строк. Весь запрос — до 25 МБ
(base64 увеличивает вложения примерно на треть).

### `/api/inbox`
```json
{ "imapHost": "imap.yandex.ru", "imapPort": 993, "username": "a@b.ru", "password": "***", "limit": 50, "since": "2026-01-01" }
```
`limit` — от 1 до 500, по умолчанию 50. Возвращаются последние письма, старые первыми:
```json
{
  "ok": true, "hasMore": true, "uidValidity": "7",
  "emails": [{
    "uid": 101, "messageId": "<...>", "from": "...", "to": "...", "subject": "...", "date": "...",
    "html": "...", "text": "...", "truncated": false,
    "attachments": [{ "filename": "a.pdf", "contentType": "application/pdf", "size": 1234 }]
  }]
}
```
- `hasMore: true` — есть более старые письма. Повторите запрос с `beforeUid`,
  равным `uid` первого письма, чтобы их дочитать.
- `attachments` — только описание, без содержимого.
- `truncated: true` — письмо больше 10 МБ, прочитано только начало.
- `html` отдаётся как есть. **CRM обязана очищать его перед показом.**

Ошибки приходят как `{ "ok": false, "error": "...", "hint": "..." }`. На эти поля опирается CRM:
- `/api/inbox`: `error` равен `IMAP_READ_FAILED`, если письма прочитать не удалось
  (CRM тогда читает ящик напрямую), или начинается с `IMAP_AUTH_FAILED`, если сервер отклонил вход.
- `/api/send`: `uncertain: true` — неизвестно, ушло ли письмо, повторять вслепую нельзя;
  `uncertain: false` — письмо точно не отправлено.

## Деплой на Render (в один клик)

1. Зайдите на <https://render.com> своим аккаунтом.
2. **New → Blueprint** → выберите этот GitHub-репозиторий.
3. Render прочитает `render.yaml` и всё настроит сам → нажмите **Apply**.
4. Через ~2 минуты сервис поднимется. Скопируйте его URL
   (вида `https://namo-email-proxy.onrender.com`).
5. Пропишите в CRM `EMAIL_PROXY_URL` (этот URL) и `EMAIL_PROXY_SECRET`
   (значение `PROXY_SECRET` из раздела Environment в Render).

### ⚠️ Про бесплатный тариф Render
Free-план **засыпает после 15 минут** без запросов. Первый запрос после сна
занимает 30–50 сек (холодный старт) — письмо может отправиться с задержкой.
Для боевой работы рекомендуется тариф **Starter ($7/мес)** — сервис не спит.
Поменять тариф можно в `render.yaml` (`plan: starter`) или в панели Render.

## Локальный запуск / другой хостинг (VPS)

```bash
npm ci
PROXY_SECRET=ваш_секрет PORT=3025 npm start
# healthcheck:
curl http://localhost:3025/health
```

Нужен Node.js 22 или новее. Тесты: `npm test` (нужен `openssl`).

Переменные окружения (можно задать в `.env` рядом с `index.js`):
- `PROXY_SECRET` (обязательна) — секрет, совпадает с `EMAIL_PROXY_SECRET` в CRM.
- `PORT` — порт (Render задаёт сам; локально по умолчанию 3025).
- `BIND_HOST` — интерфейс (по умолчанию `0.0.0.0`; за nginx можно `127.0.0.1`).
- `INSECURE_TLS_HOSTS` — почтовые хосты через запятую, для которых сертификат
  не проверяется (корпоративные серверы с самоподписанным сертификатом).
- `ALLOW_PRIVATE_HOSTS` — почтовые хосты через запятую, которым можно находиться
  во внутренней сети. Остальные внутренние адреса запрещены.
- `IMAP_DEADLINE_MS` — общий лимит времени на `/api/inbox` (по умолчанию 90000).
