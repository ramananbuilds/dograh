#!/bin/bash
D="E:/dograh/.qa"
EP=( "GET /credentials/" "GET /tts-cache" "GET /model-connections/catalog" "GET /organizations/telephony-configs" "GET /user/api-keys" "POST /organizations/call-events/test" "GET /billing/wallet" "GET /user/auth/user" )
printf "%-8s" "role"
for e in "${EP[@]}"; do printf "%-30s" "${e#GET }"; done; echo
for n in viewer member admin owner super; do
  TOK=$(cat "$D/tok_$n")
  printf "%-8s" "$n"
  for e in "${EP[@]}"; do
    M=${e%% *}; P=${e#* }
    if [ "$M" = "POST" ]; then
      CODE=$(curl -s -o /dev/null -w "%{http_code}" -m 10 -X POST "http://127.0.0.1:8000/api/v1$P" -H "Authorization: Bearer $TOK" -H "Content-Type: application/json" -d '{}')
    else
      CODE=$(curl -s -o /dev/null -w "%{http_code}" -m 10 "http://127.0.0.1:8000/api/v1$P" -H "Authorization: Bearer $TOK")
    fi
    printf "%-30s" "$CODE"
  done
  echo
done
