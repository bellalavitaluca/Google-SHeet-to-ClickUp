#!/usr/bin/env bash
# Creates the three Cloud Scheduler jobs that drive background work.
#
#   ./deploy/cloud-scheduler.sh https://my-service.a.run.app "$SCHEDULER_TOKEN"
#
# Cadences are a starting point, not a rule: 'drain-live' decides how quickly a
# ClickUp change reaches the sheet, and 'poll-edits' how quickly a hand edit
# reaches ClickUp.
set -euo pipefail

SERVICE_URL="${1:?usage: cloud-scheduler.sh <service-url> <scheduler-token> [region]}"
TOKEN="${2:?usage: cloud-scheduler.sh <service-url> <scheduler-token> [region]}"
REGION="${3:-europe-west1}"

create_job() {
  local name="$1" schedule="$2" path="$3"
  gcloud scheduler jobs create http "$name" \
    --location="$REGION" \
    --schedule="$schedule" \
    --uri="${SERVICE_URL}/jobs/${path}" \
    --http-method=POST \
    --headers="X-Scheduler-Token=${TOKEN}" \
    --attempt-deadline=600s \
    || gcloud scheduler jobs update http "$name" \
        --location="$REGION" \
        --schedule="$schedule" \
        --uri="${SERVICE_URL}/jobs/${path}" \
        --update-headers="X-Scheduler-Token=${TOKEN}"
}

# Applies queued ClickUp webhook deliveries.
create_job clickup-sync-drain-live "* * * * *"    drain-live
# Runs syncs whose cadence has come round.
create_job clickup-sync-run-due    "*/5 * * * *"  run-due
# Notices hand edits in synced sheets.
create_job clickup-sync-poll-edits "*/2 * * * *"  poll-edits

echo "Scheduler jobs created or updated in ${REGION}."
