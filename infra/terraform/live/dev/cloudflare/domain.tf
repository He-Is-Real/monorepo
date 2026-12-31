# heisreal.today's DNS, answered by Cloudflare on its free plan once the domain's name servers at
# Squarespace point here. The records are the ones Squarespace served on 30 December 2026, except
# that the website's use the values Squarespace asks for when its DNS is elsewhere
# (support.squarespace.com/hc/en-us/articles/205812378).
#
# One domain for the whole charity, not a dev one: it lives in this root because this root manages
# the charity's one Cloudflare account. Every record is DNS only (proxied = false): visitors go
# straight to Squarespace, never through Cloudflare.

locals {
  domain = "heisreal.today"

  squarespace_addresses = ["198.185.159.144", "198.185.159.145", "198.49.23.144", "198.49.23.145"]

  # Google Workspace's mail servers => priority.
  google_mail_servers = {
    "aspmx.l.google.com"      = 1
    "alt1.aspmx.l.google.com" = 5
    "alt2.aspmx.l.google.com" = 5
    "alt3.aspmx.l.google.com" = 10
    "alt4.aspmx.l.google.com" = 10
  }

  # The names of the domain's Amazon SES signing keys (DKIM). Amazon holds the keys; each record
  # points at one.
  amazon_signing_keys = [
    "54nken4odngxdqa4pvdpeb2lcciybgja",
    "cw6uuwzweaemd4trrinm3aiyjmilanot",
    "lcnubjsbe6672fck5gh5eptws564j6bs",
  ]
}

resource "cloudflare_zone" "domain" {
  account = { id = local.account_id }
  name    = local.domain
  type    = "full"

  lifecycle {
    # Without the zone the website and email stop; a new one may get other name servers.
    prevent_destroy = true
  }
}

resource "cloudflare_dns_record" "website" {
  for_each = toset(local.squarespace_addresses)

  zone_id = cloudflare_zone.domain.id
  name    = local.domain
  type    = "A"
  content = each.key
  ttl     = 1 # automatic
  proxied = false
  comment = "Squarespace website"
}

resource "cloudflare_dns_record" "website_www" {
  zone_id = cloudflare_zone.domain.id
  name    = "www.${local.domain}"
  type    = "CNAME"
  content = "ext-cust.squarespace.com"
  ttl     = 1
  proxied = false
  comment = "Squarespace website"
}

resource "cloudflare_dns_record" "mail" {
  for_each = local.google_mail_servers

  zone_id  = cloudflare_zone.domain.id
  name     = local.domain
  type     = "MX"
  content  = each.key
  priority = each.value
  ttl      = 1
  proxied  = false
  comment  = "Google Workspace email"
}

resource "cloudflare_dns_record" "google_site_verification" {
  zone_id = cloudflare_zone.domain.id
  name    = local.domain
  type    = "TXT"
  content = "\"google-site-verification=yeIWjKeVmX65DUZZ8CaHGeY_eZH2apfM7cCRjgyQJtY\""
  ttl     = 1
  proxied = false
  comment = "Proves to Google that the charity owns the domain"
}

resource "cloudflare_dns_record" "dmarc" {
  zone_id = cloudflare_zone.domain.id
  name    = "_dmarc.${local.domain}"
  type    = "TXT"
  content = "\"v=DMARC1; p=none;\""
  ttl     = 1
  proxied = false
  comment = "DMARC, as it was at Squarespace"
}

resource "cloudflare_dns_record" "amazon_signing_key" {
  for_each = toset(local.amazon_signing_keys)

  zone_id = cloudflare_zone.domain.id
  name    = "${each.key}._domainkey.${local.domain}"
  type    = "CNAME"
  content = "${each.key}.dkim.amazonses.com"
  ttl     = 1
  proxied = false
  comment = "Signs email sent through Amazon SES, as it was at Squarespace"
}

output "domain_name_servers" {
  description = "The two name servers Cloudflare gave the domain, to enter at the registrar."
  value       = cloudflare_zone.domain.name_servers
}
