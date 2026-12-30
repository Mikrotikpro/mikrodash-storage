# Removes MikroDash Storage. Files and passwords under <disk>/mdstorage are kept.
/ip firewall nat remove [find where comment="mdstorage"]
/ip firewall address-list remove [find where list="mdstorage" dynamic=no]
:foreach c in=[/container find where comment="mdstorage"] do={
  :if ([/container get $c stopped] != true) do={ /container stop $c }
  :local n 0
  :while ([/container get $c stopped] != true && $n < 60) do={ :delay 2s; :set n ($n + 1) }
  /container remove $c
}
:delay 5s
/container envs remove [find where list="mdstorage"]
/container mounts remove [find where comment="mdstorage"]
/ip firewall filter remove [find where comment="mdstorage"]
/ip address remove [find where comment="mdstorage"]
/interface bridge port remove [find where comment="mdstorage"]
/interface veth remove [find where comment="mdstorage"]
/interface bridge remove [find where comment="mdstorage"]
:if ([:tostr [/container config get layer-dir]]~"mdstorage/layers\$") do={ /container config set layer-dir="" }
:if ([:tostr [/container config get tmpdir]]~"mdstorage/tmp\$") do={ /container config set tmpdir="" }
:put "MikroDash Storage removed; your files are still on the disk."
