# MikroDash Storage installer for RouterOS 7 (7.23 or newer).
#   :global mdsDomain "cloud.example.com"     (required, must point to this router)
#   /import file-name=install.rsc
# Optional: mdsDisk (disk mount point), mdsWan (WAN interface),
#           mdsImage (registry image) or mdsFile (image tar already on the router).
# Every object it creates has comment="mdstorage" (or list name "mdstorage").

:global mdsDomain
:global mdsDisk
:global mdsWan
:global mdsImage
:global mdsFile

# ---- checks: nothing is changed until all of them pass ----
:if ([:len $mdsDomain] = 0) do={ :error "set first:  :global mdsDomain \"your.domain\"" }
:if ([:len $mdsImage] = 0) do={ :set mdsImage "ghcr.io/mikrotikpro/mikrodash-storage:0.2.0" }

:local ver [/system resource get version]
:local dot [:find $ver "."]
:local major [:tonum [:pick $ver 0 $dot]]
:local rest [:pick $ver ($dot + 1) [:len $ver]]
:local i 0
:while ([:pick $rest $i ($i + 1)]~"[0-9]") do={ :set i ($i + 1) }
:local minor [:tonum [:pick $rest 0 $i]]
:if ($major < 7 || ($major = 7 && $minor < 23)) do={ :error "RouterOS 7.23 or newer is needed (this is $ver)" }

:if ([:len [/system package find where name="container" disabled=no]] = 0) do={ :error "install the container package first" }
:if ([/system device-mode get container] != true) do={ :error "enable it first:  /system device-mode update container=yes  (then confirm with the router button)" }
:if (([:len [/container find where comment="mdstorage"]] + [:len [/interface find where comment="mdstorage"]] + [:len [/container mounts find where comment="mdstorage"]] + [:len [/container envs find where list="mdstorage"]]) > 0) do={ :error "already installed, or a failed install left parts behind; run uninstall.rsc first" }

:if ([:len $mdsDisk] = 0) do={
  :foreach d in=[/disk find where fs="ext4" mounted=yes] do={
    :if ([:len $mdsDisk] = 0) do={ :set mdsDisk [/disk get $d mount-point] }
  }
}
:if ([:len [/disk find where mount-point=$mdsDisk fs="ext4" mounted=yes]] = 0) do={ :error "no mounted ext4 disk found (format a USB disk as ext4, or set mdsDisk)" }

:if ([:len $mdsWan] = 0) do={
  :local r [/ip route find where dst-address=0.0.0.0/0 active=yes routing-table=main]
  :if ([:len $r] = 0) do={ :error "no default route; set mdsWan" }
  :local gw [:tostr [/ip route get [:pick $r 0] immediate-gw]]
  :local pct [:find $gw "%"]
  :if ([:typeof $pct] = "num") do={ :set mdsWan [:pick $gw ($pct + 1) [:len $gw]] } else={ :set mdsWan $gw }
}
:if ([:len [/interface find where name=$mdsWan]] = 0) do={ :error "WAN interface '$mdsWan' not found; set mdsWan" }

:local wanIp ""
:foreach a in=[/ip address find where interface=$mdsWan disabled=no] do={
  :local full [:tostr [/ip address get $a address]]
  :if ([:len $wanIp] = 0) do={ :set wanIp [:toip [:pick $full 0 [:find $full "/"]]] }
}
:local domainIp ""
:do { :set domainIp [:resolve $mdsDomain] } on-error={ :error "cannot resolve $mdsDomain" }
:if ($domainIp in 10.0.0.0/8 || $domainIp in 172.16.0.0/12 || $domainIp in 192.168.0.0/16 || $domainIp in 100.64.0.0/10) do={ :error "$mdsDomain points to a private address; a public IP is required" }
:if ([:len [/ip address find where address~("^" . [:tostr $domainIp] . "/")]] = 0) do={ :error "$mdsDomain is $domainIp, which is not an address of this router (WAN has $wanIp); point the domain to this router's public IP" }

:if ([:len [/ip address find where address~"^172\\.31\\.250\\."]] > 0) do={ :error "subnet 172.31.250.0/24 is already used" }
:foreach n in=[/ip firewall nat find where chain=dstnat !disabled dynamic=no] do={
  :local p [:tostr [/ip firewall nat get $n dst-port]]
  :if ($p~"(^|[,;])(80|443)([,;-]|\$)") do={ :error "a dst-nat rule already uses port 80 or 443; remove or change it first" }
}

# ---- network ----
:put "creating the network..."
/interface bridge add name=br-mdstorage comment=mdstorage
/interface veth add name=veth-mdstorage address=172.31.250.2/24 gateway=172.31.250.1 comment=mdstorage
/interface bridge port add bridge=br-mdstorage interface=veth-mdstorage comment=mdstorage
/ip address add address=172.31.250.1/24 interface=br-mdstorage comment=mdstorage

# our rules go above the router's own rules, so a default drop cannot block them
:local first do={
  :local r
  :if ($t = "filter") do={ :set r [/ip firewall filter find where chain=$c dynamic=no] }
  :if ($t = "nat") do={ :set r [/ip firewall nat find where chain=$c dynamic=no] }
  :if ([:len $r] = 0) do={ :return "" }
  :return [:pick $r 0]
}
:local add do={
  :local cmd "/ip firewall $t add chain=$c $p comment=mdstorage"
  :if ([:len [:tostr $b]] > 0) do={ :set cmd "$cmd place-before=$b" }
  [[:parse $cmd]]
}
:local a [$first t=filter c=input]
$add t=filter c=input b=$a p="action=accept protocol=udp dst-port=53 in-interface=br-mdstorage"
$add t=filter c=input b=$a p="action=accept protocol=tcp dst-port=53 in-interface=br-mdstorage"
$add t=filter c=input b=$a p="action=drop connection-state=new in-interface=br-mdstorage"
:set a [$first t=filter c=forward]
$add t=filter c=forward b=$a p="action=accept connection-state=established,related in-interface=br-mdstorage"
$add t=filter c=forward b=$a p="action=accept connection-state=established,related out-interface=br-mdstorage"
$add t=filter c=forward b=$a p="action=accept connection-nat-state=dstnat out-interface=br-mdstorage"
$add t=filter c=forward b=$a p=("action=accept in-interface=br-mdstorage out-interface=" . $mdsWan)
$add t=filter c=forward b=$a p="action=drop connection-state=new in-interface=br-mdstorage"
# no masquerade towards the container, so it sees the visitor's real address
:set a [$first t=nat c=srcnat]
$add t=nat c=srcnat b=$a p="action=accept dst-address=172.31.250.0/24"
:if ([:len [/ip firewall nat find where chain=srcnat action=masquerade !disabled]] = 0) do={ :put "WARNING: no masquerade rule found; the container needs internet access through $mdsWan" }

# ---- container ----
:put "creating the container..."
:if ([:len [:tostr [/container config get layer-dir]]] = 0) do={ /container config set layer-dir="$mdsDisk/mdstorage/layers" }
:if ([:len [:tostr [/container config get tmpdir]]] = 0) do={ /container config set tmpdir="$mdsDisk/mdstorage/tmp" }
/container mounts add list=mdstorage src="$mdsDisk/mdstorage/cfg" dst=/cfg comment=mdstorage
/container mounts add list=mdstorage src="$mdsDisk/mdstorage/data" dst=/w comment=mdstorage
/container envs add list=mdstorage key=DOMAIN value=$mdsDomain
:local dnsIp 172.31.250.1
:if ([/ip dns get allow-remote-requests] != true) do={ :set dnsIp 1.1.1.1 }
:local src "remote-image=$mdsImage"
:if ([:len $mdsFile] > 0) do={ :set src "file=$mdsFile" }
[[:parse "/container add $src interface=veth-mdstorage root-dir=$mdsDisk/mdstorage/root mountlists=mdstorage envlists=mdstorage dns=$dnsIp name=mdstorage comment=mdstorage logging=yes start-on-boot=yes restart-policy=always restart-max-count=5 restart-interval=10m memory-high=450M"]]

# the domain in an address list keeps working when the public IP changes
/ip firewall address-list add list=mdstorage address=$mdsDomain comment=mdstorage
:set a [$first t=nat c=dstnat]
$add t=nat c=dstnat b=$a p="action=dst-nat protocol=tcp dst-port=80,443 dst-address-list=mdstorage to-addresses=172.31.250.2"

:put "downloading and unpacking the image (on a slow line this can take long)..."
:local n 0
:while ([/container get [find where name=mdstorage] stopped] != true && $n < 720) do={
  :local info [/container get [find where name=mdstorage]]
  :if (($info->"download/extract failed") = true) do={ :error "the image could not be downloaded or unpacked; see /log print, then run uninstall.rsc and try again" }
  :delay 5s
  :set n ($n + 1)
}
:if ([/container get [find where name=mdstorage] stopped] != true) do={ :error "image is not ready after 60 minutes; when /container print shows it stopped, run:  /container start mdstorage" }
/container start [find where name=mdstorage]

:put ""
:put "done. open https://$mdsDomain in about 3 minutes."
:put "passwords of the first start: file $mdsDisk/mdstorage/cfg/first-passwords.txt"

# leftover globals would silently change the next install
:set mdsDomain
:set mdsDisk
:set mdsWan
:set mdsImage
:set mdsFile
