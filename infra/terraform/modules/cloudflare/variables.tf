variable "environment" {
  description = "dev or prod: in each tunnel's name and the secrets' labels."
  type        = string
}

variable "project" {
  description = "The Google Cloud project holding the tunnel token secrets."
  type        = string
}

variable "account_id" {
  description = "The Cloudflare account."
  type        = string
}

variable "api_token" {
  description = "The Cloudflare API token, for writing each tunnel's token into Secret Manager (never stored)."
  type        = string
  sensitive   = true
  ephemeral   = true
}

variable "token_script" {
  description = "Path to tools/scripts/worker-tunnel-token.sh."
  type        = string
}

variable "machines" {
  description = "The gcp root's worker_machines: name => { public_key, address }. Machines without an address get no tunnel."
  type = map(object({
    public_key = optional(string)
    address    = optional(string)
  }))
  validation {
    condition = alltrue([for name, line in var.machines :
      try(line.address, null) == null || (
        can(regex("^[0-9]+\\.[0-9]+\\.[0-9]+\\.[0-9]+$", line.address)) &&
        can(cidrhost("${line.address}/32", 0)) &&
        cidrhost("${line.address}/16", 0) == "10.213.0.0"
      )
    ])
    error_message = "Each machine's address is one IPv4 address in 10.213.0.0/16 (the worker shell's range)."
  }
  validation {
    condition     = length(distinct([for name, line in var.machines : line.address if try(line.address, null) != null])) == length([for name, line in var.machines : line.address if try(line.address, null) != null])
    error_message = "Two machines can't share an address."
  }
}

variable "shell_range" {
  description = "The range every machine's address comes from; the Cloudflare One Client sends only this through Cloudflare."
  type        = string
  default     = "10.213.0.0/16"
}

variable "shell_users" {
  description = "Emails that may enrol a Cloudflare One Client (the same people as the gcp root's shell_signer.callers)."
  type        = list(string)
}

variable "media_worker_email" {
  description = "The workers' shared identity (CWA-8p), which may read every tunnel token."
  type        = string
}
