# Dashboard "Most active accounts and addresses" (DASH-2, Joel 1 Dec 2026). Question: which accounts
# and addresses use the site most, and does any of that look like one person or bot overdoing it?
# Reader: Joel, weekly beside "How the site is used", or when a number there jumps. Last 7 days.
# What he does when it looks wrong: open the account in the admin pages, or the address's requests
# in Axiom Query, and decide whether to block it.
#
# These two tables are the only charts on any dashboard that may name an account (email, role) or
# an IP address: the owner's exception to "never by address" (LG-8, DASH-2). The definition check
# allows `user.*` and `client.ip` in exactly these two chart ids and nowhere else
# (NAMING_TABLES in .agents/skills/building-dashboards/scripts/check.mjs). Addresses are already
# logged plain (LG-2c); nothing new is stored. Staff are included and marked by role.
#
# They were on site use (LG-14d); they moved here because site use is at its 9 charts.
# People only (`local.people`): none of our tests, no uptime checks. Accounts come from the APIs'
# request events (the website's page events carry no account); addresses from every request event,
# website pages included, so an address that only reads pages shows with no account.
#
# Dashboards are made here only, never in Axiom's own editor: a hand-made one is lost or drifts
# from this file.
locals {
  accounts_charts = [
    {
      id = "about", type = "Note", x = 0, y = 0, w = 12, h = 2
      text = join(" ", [
        "**Which accounts and addresses use the site most, and does any look like one person or bot overdoing it?** People only: our tests and uptime checks are left out.",
        "These are the only two tables on any dashboard that name an account or an IP address. An address with many requests and no account is someone reading pages without signing in. How to read further: `docs/runbooks/logs.md`.",
      ])
    },
    {
      id       = "most-active-accounts", type = "Table", name = "Most active accounts (top 20)", x = 0, y = 2, w = 6, h = 9
      question = "Which accounts used the site most this week, are they staff, and from which addresses?"
      apl      = <<-APL
        ${local.ds}
        | where event == "request" and isnotempty(['user.id']) and ${local.people}
        | summarize requests = count(), days_active = dcount(bin(_time, 1d)), last_seen = max(_time),
            ip_count = dcount(tostring(['client.ip'])), ips = make_set(tostring(['client.ip']), 5)
          by account_email = tostring(['user.email']), account_role = tostring(['user.role'])
        | top 20 by requests
      APL
    },
    {
      id       = "most-active-ips", type = "Table", name = "Most active IP addresses (top 20)", x = 6, y = 2, w = 6, h = 9
      question = "Which addresses sent the most requests this week, and which accounts were seen on each?"
      apl      = <<-APL
        ${local.ds}
        | where event == "request" and isnotempty(['client.ip']) and ${local.people}
        | summarize requests = count(), signed_in_requests = countif(isnotempty(['user.id'])),
            account_count = dcountif(tostring(['user.id']), isnotempty(['user.id'])), accounts = make_set_if(tostring(['user.email']), isnotempty(['user.email']), 5),
            last_seen = max(_time)
          by ip = tostring(['client.ip'])
        | top 20 by requests
      APL
    },
  ]
}

resource "axiom_dashboard" "accounts" {
  uid = "${local.dataset}-accounts"
  dashboard = jsonencode(merge(local.dashboard_defaults, {
    name            = "Most active accounts and addresses (${local.dataset})"
    description     = "Which accounts and addresses use the site most, and does any of that look like one person or bot overdoing it?"
    timeWindowStart = "qr-now-7d"
    charts = [for c in local.accounts_charts : merge(
      { id = c.id, type = c.type },
      try({ text = c.text }, {}),
      try({ name = c.name, query = { apl = trimspace(c.apl) } }, {}),
    )]
    layout = [for c in local.accounts_charts : { i = c.id, x = c.x, y = c.y, w = c.w, h = c.h }]
  }))
}
