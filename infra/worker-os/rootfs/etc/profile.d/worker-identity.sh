# At each login on the screen console: this machine's name, key fingerprint, enrolment and its
# OpenTofu line (CWA-8q; `worker-identity` shows it again, `worker-identity qr` its QR code).
if [ -r /run/worker-identity/screen.txt ] && [ -t 1 ]; then
  case $- in *i*) cat /run/worker-identity/screen.txt ;; esac
fi
