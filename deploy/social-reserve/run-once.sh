#!/bin/sh
set -eu

cd "$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)"
case "${1:-}" in
    '') ;;
    --automatic) [ "${SOCIAL_RESERVE_AUTOSTART:-}" = 1 ] || exit 0 ;;
    *) exit 2 ;;
esac
exec 9>.reserve.lock
if ! flock -n 9; then
    [ "${1:-}" != --automatic ] || exit 0
    echo 'The reserve processor is already running.' >&2
    exit 1
fi

if [ "${LOCAL_BOT_API_OWNER:-}" != reserve ]; then
    echo 'Confirm that the publishing bot belongs to this Bot API instance with LOCAL_BOT_API_OWNER=reserve.' >&2
    exit 1
fi

test -f worker-config.json
test -f publishing-bot-token
mkdir -p bot-state worker-state media

if [ "${1:-}" = --automatic ]; then
    probe_status=0
    docker compose run --rm --no-deps -T --entrypoint node worker reserve-demand.mjs || probe_status=$?
    case "$probe_status" in
        0) ;;
        3) exit 0 ;;
        *) exit "$probe_status" ;;
    esac
fi

minimum_memory_kib=${RESERVE_MIN_MEMORY_KIB:-786432}
memory_kib=$(awk '/^MemAvailable:/ { print $2 }' /proc/meminfo)
if [ "$memory_kib" -lt "$minimum_memory_kib" ]; then
    echo 'The host has insufficient available memory for the reserve processor.' >&2
    exit 1
fi
minimum_disk_kib=${RESERVE_MIN_DISK_KIB:-5242880}
disk_kib=$(df -Pk media | awk 'END { print $4 }')
if [ "$disk_kib" -lt "$minimum_disk_kib" ]; then
    echo 'The reserve media volume has insufficient free space.' >&2
    exit 1
fi

# Build/pull separately to keep image preparation outside a publication attempt.
cleanup() {
    docker compose rm --stop --force bot-api >/dev/null
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
docker compose up -d --no-build --pull never bot-api
docker compose run --rm --no-deps -T worker
