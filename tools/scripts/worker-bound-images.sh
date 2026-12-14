# shellcheck shell=bash
# Sourced, never run, by tools/scripts/worker-disk.sh and tools/scripts/worker-bound-image-check.sh.
#
# worker_bound_images_mode IMAGE...: prints how `bootc install --bound-images` fetches the
# program images the system names (its bound images, today the media worker's):
#
#   pull    every one is on a registry (the OS image names it by digest, CWA-1). bootc pulls it
#           straight into the new disk's own store, as `bootc upgrade` does on a machine. bootc
#           cannot copy an image named by digest out of root's store ("stored"): the copy
#           refuses an index's digest ("Digest of source image's manifest would not match
#           destination reference") and a platform's own digest too ("would require changing
#           layer representation"), because the store keeps layers unpacked.
#   stored  every one is a local build (localhost/<name>:<tag>, a pull request's worker) that is
#           in root's Podman store; bootc copies it from there.
#
# Fails for a mix of both: bootc fetches all of them one way.
worker_bound_images_mode() {
  local image local_images=no registry_images=no
  for image in "$@"; do
    if [[ "$image" == localhost/* ]]; then local_images=yes; else registry_images=yes; fi
  done
  if [ "$local_images" = yes ] && [ "$registry_images" = yes ]; then
    echo "the system names both local images and images on a registry; bootc fetches them all one way" >&2
    return 1
  fi
  if [ "$local_images" = yes ]; then echo stored; else echo pull; fi
}
