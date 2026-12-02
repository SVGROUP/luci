#!/bin/sh
# BusyBox ash integration/regression test for the shipped tokenblock generator.
set -eu
APP_DIR=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
GEN="$APP_DIR/root/usr/bin/svtool-tokenblock-gen"
TMP=${TMPDIR:-/tmp}/svtool-tokenblock-test.$$
mkdir -p "$TMP/bin" "$TMP/conf.d" "$TMP/state"
trap 'rm -rf "$TMP"' EXIT HUP INT TERM

fail() {
    echo "FAIL: $*" >&2
    [ ! -f "$TMP/conf.d/_tokenblock.conf" ] || sed -n '1,240p' "$TMP/conf.d/_tokenblock.conf" >&2
    exit 1
}

cat > "$TMP/bin/uci" <<'EOF'
#!/bin/sh
set -eu
test_uci_dir=${SVTOOL_TEST_STATE:?}
[ "$1" = "-q" ] && shift
if [ "$1" = get ]; then
    key=$2
    [ -f "$test_uci_dir/$key" ] || exit 1
    cat "$test_uci_dir/$key"
elif [ "$1" = show ] && [ "$#" = 2 ] && [ "$2" = svtool_tokenblock ]; then
    cat "$test_uci_dir/sections"
elif [ "$1" = show ]; then
    key=$2
    [ -f "$test_uci_dir/$key" ] || exit 1
    printf '%s=' "$key"
    sed "s/.*/'&'/" "$test_uci_dir/$key"
else
    exit 1
fi
EOF
chmod +x "$TMP/bin/uci"
: > "$TMP/nginx-calls"
export SVTOOL_TEST_STATE="$TMP/state" SVTOOL_TEST_NGINX_LOG="$TMP/nginx-calls"
export SVTOOL_TEST_TMP="$TMP"
export PATH="$TMP/bin:$PATH"
export SVTOOL_OUT_DIR="$TMP/conf.d"
export SVTOOL_LOCK_FILE="$TMP/tokenblock.lock"
export SVTOOL_NGINX=:
export SVTOOL_TEST_TIME=00:00

cat > "$TMP/bin/nginx" <<'EOF'
#!/bin/sh
printf '%s\n' "$*" >> "${SVTOOL_TEST_NGINX_LOG:?}"
exit 0
EOF
chmod +x "$TMP/bin/nginx"

set_rule() {
    sid=$1 days=$2 start=$3 end=$4 action=$5 enabled=${6:-1}
    printf '%s\n' "$days" > "$TMP/state/svtool_tokenblock.$sid.days"
    printf '%s\n' "$start" > "$TMP/state/svtool_tokenblock.$sid.start_time"
    printf '%s\n' "$end" > "$TMP/state/svtool_tokenblock.$sid.end_time"
    printf '%s\n' "$action" > "$TMP/state/svtool_tokenblock.$sid.action"
    printf '%s\n' "$enabled" > "$TMP/state/svtool_tokenblock.$sid.enabled"
}

reset_config() {
    rm -f "$TMP/state"/*
    printf '1\n' > "$TMP/state/svtool_tokenblock.global.enabled"
    printf 'A+B[1]?\n' > "$TMP/state/svtool_tokenblock.global.token_pattern"
    for spec in \
        'mon1 Mon 18:30 20:30 deny' 'mon2 Mon 19:00 20:00 allow' \
        'tue Tue 09:00 10:00 deny' 'wed Wed 11:00 12:00 deny' \
        'thu Thu 13:00 14:00 deny' 'fri Fri 15:00 16:00 deny' \
        'sat Sat 17:00 18:00 deny' 'sun Sun 20:00 21:00 deny'; do
        set_rule $spec
    done
    : > "$TMP/state/sections"
    for sid in mon1 mon2 tue wed thu fri sat sun; do
        printf 'svtool_tokenblock.%s=rule\n' "$sid" >> "$TMP/state/sections"
    done
}

run_gen() {
    test_weekday=$1
    shift
    test_workdir=$TMP
    test_generator=$GEN
    mkdir -p "$test_workdir/date-$test_weekday"
    cat > "$test_workdir/date-$test_weekday/date" <<EOF
#!/bin/sh
if [ "\${1:-}" = "+%a" ]; then echo '$test_weekday'; else echo '2026-12-02'; fi
EOF
    chmod +x "$test_workdir/date-$test_weekday/date"
    PATH="$test_workdir/date-$test_weekday:$PATH" "$test_generator" "$@"
}

assert_contains() {
    file=$1 text=$2
    grep -F "$text" "$file" >/dev/null || fail "$file does not contain: $text"
}

assert_not_contains() {
    file=$1 text=$2
    if grep -F "$text" "$file" >/dev/null; then fail "$file unexpectedly contains: $text"; fi
}

reset_config
run_gen Wed > "$TMP/output"
OUT="$TMP/conf.d/_tokenblock.conf"
DAY="$TMP/conf.d/_tokenblock-day.conf"
assert_contains "$OUT" '"~T18:(?:3[0-9]|4[0-9]|5[0-9]):" 1;'
assert_contains "$OUT" '"~T19:[0-5][0-9]:" 0;'
assert_contains "$OUT" '"~T20:(?:0[0-9]|1[0-9]|2[0-9]):" 1;'
assert_contains "$OUT" '    Wed $svtool_wed_r0;'
assert_contains "$DAY" '    default Wed;'
assert_contains "$OUT" 'A\+B\[1\]\?'

# Each day's map is separate; changing Monday only must preserve Tuesday's map.
mon_map=$(sed -n '/map \$time_iso8601 \$svtool_mon_r0/,/^}/p' "$OUT")
tue_before=$(sed -n '/map \$time_iso8601 \$svtool_tue_r0/,/^}/p' "$OUT")
printf '19:15\n' > "$TMP/state/svtool_tokenblock.mon1.start_time"
printf '21:45\n' > "$TMP/state/svtool_tokenblock.mon1.end_time"
run_gen Wed >> "$TMP/output"
tue_after=$(sed -n '/map \$time_iso8601 \$svtool_tue_r0/,/^}/p' "$OUT")
[ "$tue_before" = "$tue_after" ] || fail 'changing Monday modified Tuesday generated rules'
for day in tue wed thu fri sat sun; do
    assert_contains "$OUT" "\$svtool_${day}_r0"
done
cp "$OUT" "$TMP/full.conf"
run_gen Wed >> "$TMP/output"
cmp -s "$TMP/full.conf" "$OUT" || fail 'idempotent generation changed main file'
assert_contains "$TMP/output" 'unchanged:'

# Cron mode switches only the selector, not the rule maps.
run_gen Thu --day-switch >> "$TMP/output"
cmp -s "$TMP/full.conf" "$OUT" || fail 'day-switch rewrote weekday rules'
assert_contains "$DAY" '    default Thu;'

# Exercise real Nginx request-time maps for all seven days. Values supplied by
# the test set stand in for $time_iso8601 and $arg_accessToken, while all
# shipped aggregation, token and final-block maps are evaluated by Nginx.
REAL_NGINX=$(command -v /usr/sbin/nginx || command -v nginx)
if [ -n "$REAL_NGINX" ]; then
    # Validate candidate maps before installing them. The live server below
    # reloads only after validation; there is no initial master to reload.
    cat > "$TMP/bin/nginx-test" <<EOF
#!/bin/sh
if [ "\${1:-}" = "-t" ]; then
    exec "$REAL_NGINX" -p "$TMP/nginx" -c "$TMP/nginx/nginx.conf" "\$@"
fi
exit 0
EOF
    chmod +x "$TMP/bin/nginx-test"
    export SVTOOL_NGINX="$TMP/bin/nginx-test"
    mkdir -p "$TMP/nginx/logs" "$TMP/nginx/client_body_temp" "$TMP/nginx/proxy_temp" \
        "$TMP/nginx/fastcgi_temp" "$TMP/nginx/uwsgi_temp" "$TMP/nginx/scgi_temp"
    : > "$TMP/nginx/logs/error.log"
    # Nginx built-ins cannot be map destinations. Each iteration substitutes
    # only the two inputs in a test copy; all other generated maps stay intact.
    sed -e 's/\$time_iso8601/\$test_time_iso8601/g' \
        -e 's/\$arg_accessToken/\$test_arg_accessToken/g' \
        "$TMP/conf.d/_tokenblock.conf" > "$TMP/nginx/generated-test.conf"
    cat > "$TMP/nginx/test-values.conf" <<'EOF'
map $host $test_time_iso8601 { default 2026-12-02T00:00:00+08:00; }
map $host $test_arg_accessToken { default A+B[1]?; }
EOF
    {
        printf 'pid %s;\nerror_log stderr notice;\n' "$TMP/nginx/nginx.pid"
        printf 'events {}\nhttp {\naccess_log off;\n'
        printf 'include %s/nginx/test-values.conf;\n' "$SVTOOL_TEST_TMP"
        printf 'include %s/nginx/generated-test.conf;\ninclude %s/conf.d/_tokenblock-day.conf;\n' "$SVTOOL_TEST_TMP" "$SVTOOL_TEST_TMP"
        printf 'server { listen 127.0.0.1:18089; location / { if ($svtool_block) { return 404; } return 204; } }\n}\n'
    } > "$TMP/nginx/nginx.conf"
    for day in Mon Tue Wed Thu Fri Sat Sun; do
        run_gen "$day" >> "$TMP/output"
        case $day in
            Mon) time=19:30 expected=404;; # first deny wins over the overlapping allow
            Tue) time=09:30 expected=404;;
            Wed) time=11:30 expected=404;;
            Thu) time=13:30 expected=404;;
            Fri) time=15:30 expected=404;;
            Sat) time=17:30 expected=404;;
            Sun) time=20:30 expected=404;;
        esac
        # Substitute only inputs in the disposable Nginx test copy; keep
        # production $time_iso8601/$arg_accessToken maps untouched.
        sed -e 's/\$time_iso8601/\$test_time_iso8601/g' \
            -e 's/\$arg_accessToken/\$test_arg_accessToken/g' \
            "$OUT" > "$TMP/nginx/generated-test.conf"
        cat > "$TMP/nginx/test-values.conf" <<EOF
map \$host \$test_time_iso8601 { default 2026-12-02T$time:00+08:00; }
map \$host \$test_arg_accessToken { default A+B[1]?; }
EOF
        "$REAL_NGINX" -t -p "$TMP/nginx" -c "$TMP/nginx/nginx.conf"
        "$REAL_NGINX" -p "$TMP/nginx" -c "$TMP/nginx/nginx.conf"
        attempt=0
        while :; do
            attempt=$((attempt + 1))
            actual=$(wget -S -O /dev/null http://127.0.0.1:18089/ 2>&1 || :)
            actual=$(printf '%s\n' "$actual" | sed -n 's/.*HTTP\/1\.[01] \([0-9][0-9]*\).*/\1/p' | head -1)
            [ "$actual" = "$expected" ] && break
            [ "$attempt" -lt 20 ] || fail "$day $time: expected HTTP $expected, got $actual"
            sleep 0.1
        done
        "$REAL_NGINX" -p "$TMP/nginx" -c "$TMP/nginx/nginx.conf" -s quit
        attempt=0
        while [ -s "$TMP/nginx/nginx.pid" ]; do
            attempt=$((attempt + 1))
            [ "$attempt" -lt 100 ] || fail 'Nginx did not stop after request test'
            sleep 0.05
        done
        # Outside every configured window the same day allows.
        cat > "$TMP/nginx/test-values.conf" <<'EOF'
map $host $test_time_iso8601 { default 2026-12-02T03:00:00+08:00; }
map $host $test_arg_accessToken { default unrelated; }
EOF
        "$REAL_NGINX" -p "$TMP/nginx" -c "$TMP/nginx/nginx.conf"
        attempt=0
        while :; do
            attempt=$((attempt + 1))
            actual=$(wget -S -O /dev/null http://127.0.0.1:18089/ 2>&1 || :)
            actual=$(printf '%s\n' "$actual" | sed -n 's/.*HTTP\/1\.[01] \([0-9][0-9]*\).*/\1/p' | head -1)
            [ "$actual" = "204" ] && break
            [ "$attempt" -lt 20 ] || fail "$day outside interval/token mismatch: expected HTTP 204, got $actual"
            sleep 0.1
        done
        "$REAL_NGINX" -p "$TMP/nginx" -c "$TMP/nginx/nginx.conf" -s quit
        attempt=0
        while [ -s "$TMP/nginx/nginx.pid" ]; do
            attempt=$((attempt + 1))
            [ "$attempt" -lt 100 ] || fail 'Nginx did not stop after request test'
            sleep 0.05
        done
    done
    echo 'PASS real Nginx: seven selectors, first-match priority, outside-window allow'
fi

printf 'PASS generator: isolated weekdays, multiple intervals, save-like edit, selector and idempotency\n'
