#!/usr/bin/env bash
# Usage: ./check0dte.sh SYMBOL YYYY-MM-DD [approx-price]
SYM=${1:?symbol}; DATE=${2:?date}; NEAR=${3:-100000}
KEY=$(grep -oP '^MASSIVE_API_KEY=\K.*' ~/.config/com.kaihive.findata/env | tr -d '"')
curl -s --max-time 45 -H "Authorization: Bearer $KEY" \
  "https://api.massive.com/v3/reference/options/contracts?underlying_ticker=$SYM&contract_type=call&expiration_date=$DATE&as_of=$DATE&limit=3" \
| python3 -c "
import json,sys
d=json.load(sys.stdin); r=d.get('results') or []
print(f'$SYM on $DATE: ' + ('HAS a same-day (0DTE) contract -> ' + r[0]['ticker'] if r else 'has NO same-day contract (0DTE correctly disabled)'))
"
