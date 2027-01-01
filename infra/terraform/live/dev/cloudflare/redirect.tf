# ishereal.today, the charity's second domain: every visit goes on to heisreal.today, answered by
# Cloudflare on its free plan. It works once the domain's name servers at its registrar are the two
# in the `redirect_domain_name_servers` output.

locals {
  redirect_domain = "ishereal.today"
}

resource "cloudflare_zone" "redirect" {
  account = { id = local.account_id }
  name    = local.redirect_domain
  type    = "full"

  lifecycle {
    # Without the zone the redirect stops; a new one may get other name servers.
    prevent_destroy = true
  }
}

# A redirect rule runs only on names that Cloudflare proxies, so unlike heisreal.today's, these
# records are proxied. 192.0.2.1 is an address reserved for documentation: no visit reaches it.
resource "cloudflare_dns_record" "redirect" {
  for_each = toset([local.redirect_domain, "www.${local.redirect_domain}"])

  zone_id = cloudflare_zone.redirect.id
  name    = each.key
  type    = "A"
  content = "192.0.2.1"
  ttl     = 1 # automatic, the only value a proxied record takes
  proxied = true
  comment = "Redirected to ${local.domain}"
}

resource "cloudflare_ruleset" "redirect" {
  zone_id = cloudflare_zone.redirect.id
  name    = "redirects"
  kind    = "zone"
  phase   = "http_request_dynamic_redirect"

  rules = [{
    ref         = "to_main_domain"
    description = "Send every visit to ${local.domain}"
    expression  = "true"
    action      = "redirect"
    action_parameters = {
      from_value = {
        status_code           = 301
        preserve_query_string = true
        target_url = {
          expression = "concat(\"https://${local.domain}\", http.request.uri.path)"
        }
      }
    }
  }]
}

# The domain sends no email, so mail servers are told to refuse any that claims to come from it.
resource "cloudflare_dns_record" "redirect_no_email" {
  for_each = {
    (local.redirect_domain)           = "v=spf1 -all"
    "_dmarc.${local.redirect_domain}" = "v=DMARC1; p=reject;"
  }

  zone_id = cloudflare_zone.redirect.id
  name    = each.key
  type    = "TXT"
  content = "\"${each.value}\""
  ttl     = 1
  proxied = false
  comment = "This domain sends no email"
}

output "redirect_domain_name_servers" {
  description = "The two name servers Cloudflare gave the redirected domain, to enter at the registrar."
  value       = cloudflare_zone.redirect.name_servers
}
