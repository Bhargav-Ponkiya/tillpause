#!/bin/sh
# Prints one line every half second for a container id: total, anon, file and kernel bytes, OOM kills, CPU microseconds, peak bytes since start.
dir=/sys/fs/cgroup/system.slice/docker-$1.scope
while [ -d "$dir" ]; do
  echo "$(cat "$dir/memory.current") $(awk '/^anon /{a=$2} /^file /{f=$2} /^kernel /{k=$2} END{print a, f, k}' "$dir/memory.stat") $(awk '/^oom_kill /{print $2}' "$dir/memory.events") $(awk '/^usage_usec/{print $2}' "$dir/cpu.stat") $(cat "$dir/memory.peak")"
  sleep 0.5
done
