# Fixtures

`payloads.ts` holds the Datadis payloads the tests run on. They are **shaped from
open-source clients (python-edata, MrMarble/datadis), not captured live**: the
envelopes and key names are the ones those clients read, and every value is
invented, including the CUPS and the addresses.

Once an account has run `pontix capture datadis`, replace them with a trimmed,
scrubbed copy (CUPS, address, postal code, municipality and the readings
themselves identify a household) and record the capture date here.
