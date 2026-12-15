# HEAVY
MY FIRST APPLICATION BUILT USING VS CODE

## Parent-confirmed leave approval

Face-based leave approval calls the saved parent phone through Twilio. The parent presses **1** to approve or **2** to decline; no answer or decline leaves the leave unapproved. No call recording is configured.

Configure these environment variables on the server:

- `TWILIO_ACCOUNT_SID`
- `TWILIO_AUTH_TOKEN`
- `TWILIO_FROM_NUMBER` — Twilio voice number in E.164 format
- `PUBLIC_BASE_URL` — the app's publicly reachable HTTPS base URL, required for signed Twilio callbacks

Keep credentials out of source control. Parent numbers with 10 digits are treated as Indian numbers and receive the `+91` prefix; other numbers must use E.164 format.
