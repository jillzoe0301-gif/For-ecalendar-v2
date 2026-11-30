# Dorm meeting booking integration

The FOR-e Dorm backend uses this function to read the active Calendar staff
directory and create or adjust its next meeting-room reservation. The source
meeting ID is bound to exactly one Calendar reservation. Calendar checks existing
single-day and repeating room reservations before saving.

Apply the corresponding `dorm_meeting_bridge` database migration before
deploying this function. Deploy with gateway JWT verification disabled
(`verify_jwt=false`): the function verifies a dedicated 256-bit bearer
credential by comparing its SHA-256 digest in the restricted database function.
The Calendar RPC is executable only by the Calendar service role. The caller's
identity is provided by the already-authenticated Dorm backend and matched to
an active Calendar staff account with room-booking permissions.

The shared credential is provisioned separately in the two projects' restricted
server-only schemas. Do not commit credentials, expose them in the browser,
or use a general-purpose service-role credential from one project in the other.
