# Validate the image with virtual Microsoft-enrolled UEFI variables. No host disks.
ovmf="$root/usr/share/OVMF"
cp "$ovmf/OVMF_VARS_4M.ms.fd" "$root/test-vars.fd"
log="$out/boot.log"
timeout 145 qemu-system-x86_64 -machine q35,accel=tcg,smm=on -cpu max -m 1024 -smp 2 \
  -nodefaults -no-reboot -display none -nic none -monitor none -serial stdio \
  -global driver=cfi.pflash01,property=secure,value=on \
  -drive "if=pflash,format=raw,unit=0,file=$ovmf/OVMF_CODE_4M.secboot.fd,readonly=on" \
  -drive "if=pflash,format=raw,unit=1,file=$root/test-vars.fd" \
  -drive "if=virtio,format=raw,readonly=on,file=$image" -L "$root/usr/share/qemu" > "$log" 2>&1 || { tail -c 950 "$log"; exit 1; }
tail -c 1000 "$log"
grep -q 'FDBT-NO-RADIO' "$log"
grep -q 'SecureBoot=1' "$log"
