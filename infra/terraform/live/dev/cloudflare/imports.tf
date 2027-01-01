# Adopts the zone and records that already exist in Cloudflare. Joel added the zone in the dashboard on
# 30 December 2026, because the API token can't create one (README, "Cloudflare"), and the records
# were applied from this branch that day, then dropped from state so that no apply of main could
# delete them before this merged. Does nothing once applied, so it can go in a later change.

import {
  to = cloudflare_zone.domain
  id = "700fd12617ef5ce3f66b1da66496734b"
}

import {
  to = cloudflare_dns_record.website["198.49.23.145"]
  id = "700fd12617ef5ce3f66b1da66496734b/705d381a1be5aad764c654877f4c2b54"
}

import {
  to = cloudflare_dns_record.website_www
  id = "700fd12617ef5ce3f66b1da66496734b/d5ed0dec90bb1ea0787f4b08598d8151"
}

import {
  to = cloudflare_dns_record.mail["alt1.aspmx.l.google.com"]
  id = "700fd12617ef5ce3f66b1da66496734b/5738fc892bbe0cffa389e576859fcd8d"
}

import {
  to = cloudflare_dns_record.mail["alt2.aspmx.l.google.com"]
  id = "700fd12617ef5ce3f66b1da66496734b/13235add640f62d3c75493413c874d24"
}

import {
  to = cloudflare_dns_record.mail["alt3.aspmx.l.google.com"]
  id = "700fd12617ef5ce3f66b1da66496734b/6a3e4afaafe481f54d30921adc426588"
}

import {
  to = cloudflare_dns_record.mail["alt4.aspmx.l.google.com"]
  id = "700fd12617ef5ce3f66b1da66496734b/a28ec9d561d6bbb6b95fa01cf88e45e8"
}

import {
  to = cloudflare_dns_record.mail["aspmx.l.google.com"]
  id = "700fd12617ef5ce3f66b1da66496734b/8f39632e4a35b9a0b5b486717a940b85"
}

import {
  to = cloudflare_dns_record.dmarc
  id = "700fd12617ef5ce3f66b1da66496734b/1ccfa1194565d3bbd7f43d89a6e58d38"
}

import {
  to = cloudflare_dns_record.google_site_verification
  id = "700fd12617ef5ce3f66b1da66496734b/d81152f051d9b85fef07de80e91bd367"
}

import {
  to = cloudflare_dns_record.website["198.185.159.145"]
  id = "700fd12617ef5ce3f66b1da66496734b/bf00a239f0b10c1fee0a9ead22174358"
}

import {
  to = cloudflare_dns_record.website["198.185.159.144"]
  id = "700fd12617ef5ce3f66b1da66496734b/1677492d1d3a9fe4bf0dddf4c74f882a"
}

import {
  to = cloudflare_dns_record.website["198.49.23.144"]
  id = "700fd12617ef5ce3f66b1da66496734b/4dc9c48db4ae16942618ab60b275ae24"
}

# ishereal.today's zone, added on 1 January 2027 with the `cf` CLI for the same reason.
import {
  to = cloudflare_zone.redirect
  id = "4c10cc28ea638797b1b82f7954b1c100"
}
