# Refund Policy Demonstration Service

Local, non-production demonstration service outside the Forge runtime (`v1-7day` and `v2-30day`).
Both versions pass control checks at `7` (`true`) and `31` (`false`).
When the exported Day Eight witness at `8` (new expectation `true`) is passed into the fixed adapter:
- `v1-7day` returns `false` and **fails** the new expectation.
- `v2-30day` returns `true` and **passes** the new expectation.
