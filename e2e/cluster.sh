#!/usr/bin/env bash
# Sobe um cluster k3s, um bastion SSH e as cargas do teste `e2e_cluster`, em containers Docker.
# As chaves e senhas são descartáveis e só valem aqui. Uso: ./e2e/cluster.sh [pasta-de-trabalho]
# Para apagar tudo: docker rm -f -v lumen-k3s lumen-bastion
# Com pouco disco, K3S_ARGS="--tmpfs /var/lib/rancher --tmpfs /var/lib/kubelet" guarda o cluster na memória.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
W="${1:-$PWD/.e2e-cluster}"
mkdir -p "$W/bin"
cd "$W"
W="$PWD"

echo "== cluster"
docker run -d --name lumen-k3s --hostname lumen-k3s --privileged ${K3S_ARGS:-} -p 127.0.0.1:16443:6443 rancher/k3s:v1.33.4-k3s1 \
  server --tls-san lumen-k3s --tls-san 127.0.0.1 --disable traefik --disable servicelb --disable local-storage >/dev/null
IP="$(docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' lumen-k3s)"
export KUBECONFIG="$W/base.yaml"
for _ in $(seq 60); do
  docker exec lumen-k3s cat /etc/rancher/k3s/k3s.yaml 2>/dev/null | sed 's/127.0.0.1:6443/127.0.0.1:16443/' > base.yaml || true
  [ -s base.yaml ] && kubectl get serviceaccount default </dev/null >/dev/null 2>&1 && break
  sleep 1
done
until kubectl apply -f "$HERE/cluster.yaml" </dev/null; do sleep 2; done
kubectl -n demo create token prom --duration 6h > token

echo "== bastion"
[ -f id ] || ssh-keygen -q -t ed25519 -N '' -f id
docker run -d --name lumen-bastion --add-host "lumen-k3s:$IP" -p 127.0.0.1:12222:22 --entrypoint sh -e PUB="$(cat id.pub)" nginx:alpine -c '
  apk add -q openssh && ssh-keygen -A
  for u in ops pwd; do adduser -D $u; echo "$u:s3cret-e2e" | chpasswd; done
  mkdir -p /home/ops/.ssh && echo "$PUB" > /home/ops/.ssh/authorized_keys && chown -R ops /home/ops/.ssh && chmod 700 /home/ops/.ssh
  sed -i "s/^#*AllowTcpForwarding.*/AllowTcpForwarding yes/" /etc/ssh/sshd_config
  exec /usr/sbin/sshd -D -e' >/dev/null

echo "== kubeconfigs, ssh e plugin de login"
# Um ssh que não lê nem escreve no ~/.ssh de quem roda o teste.
: > known; : > sshcfg
cat > bin/ssh <<EOF
#!/bin/sh
exec $(command -v ssh) -F $W/sshcfg -o UserKnownHostsFile=$W/known -o GlobalKnownHostsFile=/dev/null -o IdentityAgent=none "\$@"
EOF
cat > bin/fake-login <<EOF
#!/bin/sh
printf 'MFA code: ' >&2
read code </dev/tty
[ "\$code" = 123456 ] || { echo 'wrong code' >&2; exit 1; }
printf '{"apiVersion":"client.authentication.k8s.io/v1","kind":"ExecCredential","status":{"token":"%s"}}' "\$(cat $W/token)"
EOF
chmod +x bin/*
# Nomes próprios em cada kubeconfig, para os contextos não se confundirem.
rename() { sed -E "s/^(current-context: | *name: |- name: | +cluster: | +user: )default\$/\1$1/"; }
rename direct < base.yaml > direct.yaml
for n in viassh viasshpw; do sed 's#https://127.0.0.1:16443#https://lumen-k3s:6443#' base.yaml | rename $n > "$n.yaml"; done
mv viassh.yaml ssh.yaml; mv viasshpw.yaml sshpw.yaml
{ rename mfa < base.yaml | sed '/^users:/,$d'; cat <<EOF; } > mfa.yaml
users:
- name: mfa
  user:
    exec:
      apiVersion: client.authentication.k8s.io/v1
      command: $W/bin/fake-login
      interactiveMode: IfAvailable
EOF
echo "pronto em $W"
