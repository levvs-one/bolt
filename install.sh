#!/bin/sh
# Установка Bolt на чистый сервер Linux: Docker, панель, база, Valkey и Caddy с HTTPS.
#   curl -fsSL https://raw.githubusercontent.com/levvs-one/bolt/main/install.sh | sh
# Подключение страницы подписки после выпуска API-токена в панели:
#   sh /opt/bolt/install.sh --subscription-token <токен>
set -eu

REPOSITORY_RAW="${BOLT_REPOSITORY_RAW:-https://raw.githubusercontent.com/levvs-one/bolt/main}"
INSTALL_DIR="${BOLT_DIR:-/opt/bolt}"
WAIT_TIMEOUT_SECONDS="${BOLT_WAIT_TIMEOUT_SECONDS:-300}"
ENV_FILE=".env"
SECRET_BYTES=32
SECRET_GENERATION_ERROR="не удалось сгенерировать секрет"

say() { printf '%s\n' "$*"; }
fail() { printf 'Ошибка: %s\n' "$*" >&2; exit 1; }

case "$WAIT_TIMEOUT_SECONDS" in
    *[!0-9]*|'') fail "BOLT_WAIT_TIMEOUT_SECONDS должен быть целым положительным числом" ;;
esac
[ "$WAIT_TIMEOUT_SECONDS" -gt 0 ] || fail "BOLT_WAIT_TIMEOUT_SECONDS должен быть больше нуля"

secret() {
    random_bytes=$(od -An -tx1 -N"$SECRET_BYTES" /dev/urandom) || fail "$SECRET_GENERATION_ERROR"
    random_hex=$(printf '%s' "$random_bytes" | tr -d ' \n') || fail "$SECRET_GENERATION_ERROR"
    [ "${#random_hex}" -eq "$((SECRET_BYTES * 2))" ] || fail "$SECRET_GENERATION_ERROR"
    case "$random_hex" in *[!0-9a-f]*) fail "$SECRET_GENERATION_ERROR" ;; esac
    printf '%s' "$random_hex"
}

# Значение передаётся через окружение, а не через шаблон: спецсимволы в нём ничего не ломают.
set_env() (
    temporary_env=$(mktemp "${ENV_FILE}.XXXXXX")
    trap 'rm -f "$temporary_env"' 0
    KEY="$1" VALUE="$2" awk '
        BEGIN { key = ENVIRON["KEY"]; value = ENVIRON["VALUE"] }
        index($0, key "=") == 1 { print key "=" value; found = 1; next }
        { print }
        END { if (!found) print key "=" value }
    ' "$ENV_FILE" > "$temporary_env"
    mv "$temporary_env" "$ENV_FILE"
    chmod 600 "$ENV_FILE"
)

# При запуске через curl | sh стандартный ввод занят скриптом, поэтому вопросы читаются из терминала.
ask() {
    printf '%s: ' "$1" > /dev/tty
    read -r answer < /dev/tty
    [ -n "$answer" ] || fail "$1 не может быть пустым"
    printf '%s' "$answer"
}

# Домен из вставленного адреса: без схемы, пути и пробелов. Он же адрес сайта в Caddy.
bare_domain() { printf '%s' "$1" | sed -e 's/[[:space:]]//g' -e 's#^[A-Za-z]*://##' -e 's#/.*$##'; }

compose() { docker compose --project-directory "$INSTALL_DIR" "$@"; }

enable_subscription_page() {
    [ -f "$INSTALL_DIR/.env" ] || fail "Bolt ещё не установлен в $INSTALL_DIR"
    cd "$INSTALL_DIR"
    set_env SUBSCRIPTION_PAGE_API_TOKEN "$1"
    compose --profile subscription up -d --wait --wait-timeout "$WAIT_TIMEOUT_SECONDS"
    say "Страница подписки запущена: https://$(sed -n 's/^SUBSCRIPTION_DOMAIN=//p' .env)"
}

if [ "${1:-}" = "--subscription-token" ]; then
    [ -n "${2:-}" ] || fail "после --subscription-token нужен токен"
    enable_subscription_page "$2"
    exit 0
fi

[ "$(id -u)" -eq 0 ] || fail "запустите от root"
command -v curl > /dev/null || fail "нужен curl"

if ! command -v docker > /dev/null; then
    say "Ставлю Docker..."
    curl -fsSL https://get.docker.com | sh
fi
docker compose version > /dev/null 2>&1 || fail "нужен Docker Compose v2"

mkdir -p "$INSTALL_DIR"
cd "$INSTALL_DIR"

(
    temporary_install=$(mktemp -d .install.XXXXXX)
    trap 'rm -rf "$temporary_install"' 0
    for file in docker-compose.yml Caddyfile install.sh; do
        curl -fsSL "$REPOSITORY_RAW/$file" -o "$temporary_install/$file"
        [ -s "$temporary_install/$file" ] || fail "загружен пустой $file"
    done
    sh -n "$temporary_install/install.sh"
    for file in docker-compose.yml Caddyfile; do
        if [ -e "$file" ]; then
            say "Сохраняю существующий $INSTALL_DIR/$file."
        else
            mv "$temporary_install/$file" "$file"
        fi
    done
    mv "$temporary_install/install.sh" install.sh
    exit 0
)

if [ -f .env ]; then
    say "Нашёл $INSTALL_DIR/.env, оставляю как есть и обновляю контейнеры."
else
    ENV_FILE=".env.new"
    curl -fsSL "$REPOSITORY_RAW/.env.example" -o "$ENV_FILE"
    chmod 600 "$ENV_FILE"

    panel_domain=$(bare_domain "${PANEL_DOMAIN:-$(ask 'Домен панели, например panel.example.com')}")
    subscription_domain=$(bare_domain "${SUBSCRIPTION_DOMAIN:-$(ask 'Домен подписок, например sub.example.com')}")
    [ -n "$panel_domain" ] && [ -n "$subscription_domain" ] || fail "домен не может быть пустым"
    database_password=$(secret)
    app_secret=$(secret)
    metrics_password=$(secret)
    subscription_page_jwt_secret=$(secret)

    set_env PANEL_DOMAIN "$panel_domain"
    set_env FRONT_END_DOMAIN "$panel_domain"
    set_env SUBSCRIPTION_DOMAIN "$subscription_domain"
    set_env SUB_PUBLIC_DOMAIN "$subscription_domain"
    set_env APP_SECRET "$app_secret"
    set_env METRICS_PASS "$metrics_password"
    set_env POSTGRES_PASSWORD "$database_password"
    set_env DATABASE_URL "postgresql://bolt:$database_password@bolt-db:5432/bolt"
    set_env SUBSCRIPTION_PAGE_JWT_SECRET "$subscription_page_jwt_secret"
    mv "$ENV_FILE" .env
    ENV_FILE=".env"
fi

if [ -n "$(sed -n 's/^SUBSCRIPTION_PAGE_API_TOKEN=//p' "$ENV_FILE")" ]; then
    set -- --profile subscription
else
    set --
fi

compose "$@" pull
compose "$@" up -d --wait --wait-timeout "$WAIT_TIMEOUT_SECONDS"

panel_domain=$(sed -n 's/^PANEL_DOMAIN=//p' .env)
say ""
say "Bolt запущен: https://$panel_domain"
say "1. Откройте панель и создайте администратора."
say "2. В панели: Настройки, Токены API, создайте токен."
say "3. Запустите страницу подписки: sh $INSTALL_DIR/install.sh --subscription-token <токен>"
