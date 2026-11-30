# A small root in the shape of infra/terraform/live/dev/axiom, for building-dashboards.test.mjs.
resource "axiom_dataset" "logs" {
  name = "fixture-logs"
}

locals {
  dataset = axiom_dataset.logs.name
  ds      = "['${axiom_dataset.logs.name}']"
  dashboard_defaults = {
    owner           = "X-AXIOM-EVERYONE"
    refreshTime     = 0
    timeWindowStart = "qr-now-24h"
  }
}
