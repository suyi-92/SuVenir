/** Foreground Linux sampler. No remote installation or persistent state. */
export function buildLinuxMonitorScript(attempt: string, intervalSeconds = 5): string {
  if (!/^[a-zA-Z0-9-]{1,100}$/u.test(attempt)) throw new Error("监控标识无效");
  if (!Number.isInteger(intervalSeconds) || intervalSeconds < 1 || intervalSeconds > 60)
    throw new Error("采样间隔无效");
  return String.raw`set -eu
LC_ALL=C
export LC_ALL
attempt='@ATTEMPT@'
interval=@INTERVAL@
[ "$(uname -s)" = Linux ] || { printf '%s\n' 'Linux monitoring requires Linux' >&2; exit 2; }
command -v awk >/dev/null && command -v sleep >/dev/null || exit 2
boot=unknown
[ ! -r /proc/sys/kernel/random/boot_id ] || read -r boot < /proc/sys/kernel/random/boot_id
ticks=$(getconf CLK_TCK 2>/dev/null || true)
case "$ticks" in ''|*[!0-9]*) ticks=0;; esac
directory=''
disk_pid=''
if command -v df >/dev/null && command -v timeout >/dev/null && command -v mktemp >/dev/null && command -v mv >/dev/null && command -v rm >/dev/null; then
  directory=$(mktemp -d -t suterm-monitor.XXXXXXXX 2>/dev/null || true)
fi
cleanup() {
  trap - EXIT HUP INT TERM PIPE
  if [ -n "$disk_pid" ]; then
    kill "$disk_pid" 2>/dev/null || true
    wait "$disk_pid" 2>/dev/null || true
  fi
  [ -z "$directory" ] || rm -rf -- "$directory"
}
trap cleanup EXIT
trap 'exit 0' HUP INT TERM PIPE
start_disk() {
  (
    child=''
    trap 'if [ -n "$child" ]; then kill -TERM -- "-$child" 2>/dev/null || kill "$child" 2>/dev/null || true; wait "$child" 2>/dev/null || true; fi; exit 0' HUP INT TERM
    timeout -k 1s 3s sh -c 'ulimit -f 2048; exec df -kl --output=fstype,size,used,avail,pcent,target -x tmpfs -x devtmpfs' > "$directory/raw" 2> "$directory/error" &
    child=$!
    code=0
    wait "$child" || code=$?
    child=''
    read -r disk_uptime ignored < /proc/uptime
    printf 'BEGIN\t1\t%s\tdisk\t%s\t%s\t%s\n' "$attempt" "$disk_seq" "$disk_uptime" "$boot" > "$directory/result"
    if [ "$code" -eq 0 ]; then
      awk 'function esc(s){gsub(/%/,"%25",s);gsub(/\t/,"%09",s);gsub(/\r/,"%0D",s);return s}
        NR>1 && NF>=6 {target=$0;for(i=1;i<=5;i++)sub(/^[[:space:]]*[^[:space:]]+/,"",target);sub(/^[[:space:]]+/,"",target);pct=$5;sub(/%$/,"",pct);printf "FS\t%s\t%s\t%s\t%s\t%s\t%s\n",esc($1),$2,$3,$4,pct,esc(target)}' "$directory/raw" >> "$directory/result"
      printf 'STATUS\tok\n' >> "$directory/result"
    else
      printf 'STATUS\terror\n' >> "$directory/result"
    fi
    printf 'END\t%s\tdisk\t%s\n' "$attempt" "$disk_seq" >> "$directory/result"
    mv -- "$directory/result" "$directory/ready"
  ) &
  disk_pid=$!
}
seq=0
disk_seq=0
while :; do
  read -r uptime ignored < /proc/uptime
  started=$uptime
  seq=$((seq+1))
  printf 'BEGIN\t1\t%s\tmain\t%s\t%s\t%s\n' "$attempt" "$seq" "$uptime" "$boot"
  awk '$1=="cpu"{printf "CPU";for(i=2;i<=9;i++)printf "\t%s",$i;print "";exit}' /proc/stat 2>/dev/null || true
  awk '$1=="MemTotal:"{total=$2}$1=="MemAvailable:"{available=$2}END{printf "MEM\t%s\t%s\n",total,available}' /proc/meminfo 2>/dev/null || true
  awk 'function esc(s){gsub(/%/,"%25",s);gsub(/\t/,"%09",s);gsub(/\r/,"%0D",s);return s}
    /:/ {name=$0;sub(/:.*/,"",name);gsub(/^[[:space:]]+|[[:space:]]+$/,"",name);data=$0;sub(/^[^:]*:[[:space:]]*/,"",data);split(data,v,/[[:space:]]+/);idx="";path="/sys/class/net/"name"/ifindex";getline idx < path;close(path);printf "NET\t%s\t%s\t%s\t%s\n",esc(name),idx,v[1],v[9]}' /proc/net/dev 2>/dev/null || true
  awk -v ticks="$ticks" '
    function esc(s){gsub(/%/,"%25",s);gsub(/\t/,"%09",s);gsub(/\r/,"%0D",s);gsub(/\n/,"%0A",s);return s}
    function readstat(path, line,piece){line="";while((getline piece < path)>0){if(line!="")line=line"\n";line=line piece}close(path);return line}
    BEGIN {
      read_count=0;missing=0;limited=0;
      for (entry=1;entry<ARGC;entry++) {
        if(read_count>=2048){limited=1;break}read_count++;
        path=ARGV[entry];line=readstat(path);if(line==""){missing++;continue}
        pid=line;sub(/ .*/,"",pid);rest=line;sub(/^.*\) /,"",rest);split(rest,v,/ /);
        if(pid!~/^[0-9]+$/ || v[12]!~/^[0-9]+$/ || v[13]!~/^[0-9]+$/ || v[20]!~/^[0-9]+$/){missing++;continue}
        start=v[20];utime=v[12];stime=v[13];comm=line;sub(/^[^(]*\(/,"",comm);sub(/\)[^)]*$/,"",comm);
        status_path=path;sub(/stat$/,"status",status_path);rss="";
        while((getline status < status_path)>0)if(status~/^VmRSS:/){split(status,m,/[[:space:]]+/);rss=m[2]}close(status_path);
        verify=readstat(path);sub(/^.*\) /,"",verify);split(verify,w,/ /);if(w[20]!=start){missing++;continue}
        printf "PROC\t%s\t%s\t%s\t%s\t%s\t%s\n",pid,start,utime,stime,rss,esc(comm);
      }
      printf "META\t%s\t%s\t%s\t%s\n",ticks,read_count,missing,limited;
      exit;
    }' /proc/[0-9]*/stat 2>/dev/null || true
  printf 'END\t%s\tmain\t%s\n' "$attempt" "$seq"
  if [ -z "$directory" ]; then
    disk_seq=$((disk_seq+1))
    printf 'BEGIN\t1\t%s\tdisk\t%s\t%s\t%s\nSTATUS\tunavailable\nEND\t%s\tdisk\t%s\n' "$attempt" "$disk_seq" "$uptime" "$boot" "$attempt" "$disk_seq"
  elif [ -f "$directory/ready" ]; then
    wait "$disk_pid" 2>/dev/null || true
    disk_pid=''
    cat "$directory/ready"
    rm -- "$directory/ready"
  fi
  if [ -n "$directory" ] && [ -z "$disk_pid" ]; then disk_seq=$((disk_seq+1)); start_disk; fi
  read -r now ignored < /proc/uptime
  delay=$(awk -v started="$started" -v now="$now" -v interval="$interval" 'BEGIN{elapsed=now-started;next_tick=(int(elapsed/interval)+1)*interval;printf "%.2f",next_tick-elapsed}')
  sleep "$delay" &
  sleeper=$!
  trap 'kill "$sleeper" 2>/dev/null || true; wait "$sleeper" 2>/dev/null || true; exit 0' HUP INT TERM PIPE
  wait "$sleeper" || true
  trap 'exit 0' HUP INT TERM PIPE
done
`.replaceAll("@ATTEMPT@", attempt).replaceAll("@INTERVAL@", String(intervalSeconds));
}

export function buildLinuxMonitorCommand(attempt: string): string {
  return `sh -c '${buildLinuxMonitorScript(attempt).replaceAll("'", "'\\''")}'`;
}
