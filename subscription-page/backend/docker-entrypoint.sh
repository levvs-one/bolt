#!/bin/sh
set -eu

echo "Starting entrypoint script..."
if [ -z "${INTERNAL_JWT_SECRET:-}" ]; then
    INTERNAL_JWT_SECRET="$(node -e "console.log(require('crypto').randomBytes(64).toString('hex'))")"
fi
export INTERNAL_JWT_SECRET

echo "Entrypoint script completed."
exec "$@"
