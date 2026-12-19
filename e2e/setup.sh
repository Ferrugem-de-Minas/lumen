#!/usr/bin/env bash
# Sobe um ambiente de teste do SSO: Keycloak 26 (HTTPS) + kube-apiserver 1.33 com OIDC,
# tudo em containers Docker. Não precisa de kubelet: serve para testar login, refresh,
# RBAC, listas, watch, YAML e Helm. Uso: ./e2e/setup.sh [pasta-de-trabalho]
set -euo pipefail
W="${1:-$PWD/.e2e}"
mkdir -p "$W/pki"
cd "$W"

echo "== certificados"
openssl req -x509 -newkey rsa:2048 -nodes -keyout ca.key -out ca.crt -days 30 -subj "/CN=lumen-test-ca" \
  -addext "basicConstraints=critical,CA:TRUE" -addext "keyUsage=critical,keyCertSign,cRLSign" 2>/dev/null
openssl req -newkey rsa:2048 -nodes -keyout kc.key -out kc.csr -subj "/CN=keycloak" 2>/dev/null
printf "subjectAltName=DNS:keycloak,DNS:localhost,IP:127.0.0.1\nkeyUsage=digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\n" > kc.cnf
openssl x509 -req -in kc.csr -CA ca.crt -CAkey ca.key -CAcreateserial -out kc.crt -days 30 -extfile kc.cnf 2>/dev/null
cd pki
openssl req -x509 -newkey rsa:2048 -nodes -keyout ca.key -out ca.crt -days 30 -subj "/CN=lumen-k8s-ca" 2>/dev/null
printf "subjectAltName=DNS:kubernetes,DNS:localhost,IP:127.0.0.1,IP:172.30.0.11,IP:10.96.0.1\nextendedKeyUsage=serverAuth\n" > api.cnf
openssl req -newkey rsa:2048 -nodes -keyout apiserver.key -out apiserver.csr -subj "/CN=kube-apiserver" 2>/dev/null
openssl x509 -req -in apiserver.csr -CA ca.crt -CAkey ca.key -CAcreateserial -out apiserver.crt -days 30 -extfile api.cnf 2>/dev/null
printf "extendedKeyUsage=clientAuth\n" > client.cnf
openssl req -newkey rsa:2048 -nodes -keyout admin.key -out admin.csr -subj "/O=system:masters/CN=admin" 2>/dev/null
openssl x509 -req -in admin.csr -CA ca.crt -CAkey ca.key -CAcreateserial -out admin.crt -days 30 -extfile client.cnf 2>/dev/null
openssl genrsa -out sa.key 2048 2>/dev/null && openssl rsa -in sa.key -pubout -out sa.pub 2>/dev/null
cp ../ca.crt keycloak-ca.crt
chmod 644 ./* ../kc.key
cd ..

echo "== containers"
docker network create --subnet 172.30.0.0/24 lumen-e2e >/dev/null 2>&1 || true
docker rm -f e2e-etcd e2e-keycloak e2e-apiserver e2e-cm >/dev/null 2>&1 || true
docker run -d --name e2e-etcd --network lumen-e2e --ip 172.30.0.10 registry.k8s.io/etcd:3.5.21-0 \
  etcd --data-dir=/tmp/etcd --listen-client-urls=http://0.0.0.0:2379 --advertise-client-urls=http://172.30.0.10:2379 >/dev/null
docker run -d --name e2e-keycloak --network lumen-e2e --ip 172.30.0.12 --hostname keycloak -p 8443:8443 \
  -v "$W/kc.crt:/certs/kc.crt:ro" -v "$W/kc.key:/certs/kc.key:ro" \
  -e KC_BOOTSTRAP_ADMIN_USERNAME=admin -e KC_BOOTSTRAP_ADMIN_PASSWORD=admin \
  -e KC_HTTPS_CERTIFICATE_FILE=/certs/kc.crt -e KC_HTTPS_CERTIFICATE_KEY_FILE=/certs/kc.key \
  keycloak/keycloak:26.3 start-dev --https-port=8443 --hostname=https://keycloak:8443 --http-enabled=false >/dev/null
docker run -d --name e2e-apiserver --network lumen-e2e --ip 172.30.0.11 -p 6443:6443 -v "$W/pki:/pki:ro" \
  registry.k8s.io/kube-apiserver:v1.33.1 kube-apiserver \
  --etcd-servers=http://172.30.0.10:2379 --secure-port=6443 --advertise-address=172.30.0.11 \
  --tls-cert-file=/pki/apiserver.crt --tls-private-key-file=/pki/apiserver.key --client-ca-file=/pki/ca.crt \
  --service-account-issuer=https://kubernetes.default.svc --service-account-key-file=/pki/sa.pub \
  --service-account-signing-key-file=/pki/sa.key --service-cluster-ip-range=10.96.0.0/12 --authorization-mode=RBAC \
  --oidc-issuer-url=https://keycloak:8443/realms/lumen --oidc-client-id=kubernetes \
  --oidc-username-claim=preferred_username --oidc-username-prefix=oidc: \
  --oidc-groups-claim=groups --oidc-groups-prefix=oidc: --oidc-ca-file=/pki/keycloak-ca.crt >/dev/null

cat > admin.kubeconfig <<KC
apiVersion: v1
kind: Config
clusters: [{name: e2e, cluster: {server: "https://127.0.0.1:6443", certificate-authority: "$W/pki/ca.crt"}}]
users: [{name: admin, user: {client-certificate: "$W/pki/admin.crt", client-key: "$W/pki/admin.key"}}]
contexts: [{name: e2e-admin, context: {cluster: e2e, user: admin}}]
current-context: e2e-admin
KC
sed "s#https://127.0.0.1:6443#https://172.30.0.11:6443#; s#$W/pki#/pki#g" admin.kubeconfig > pki/cm.kubeconfig
docker run -d --name e2e-cm --network lumen-e2e --ip 172.30.0.13 -v "$W/pki:/pki:ro" registry.k8s.io/kube-controller-manager:v1.33.1 \
  kube-controller-manager --kubeconfig=/pki/cm.kubeconfig --authentication-kubeconfig=/pki/cm.kubeconfig \
  --authorization-kubeconfig=/pki/cm.kubeconfig --service-account-private-key-file=/pki/sa.key --root-ca-file=/pki/ca.crt \
  --leader-elect=false --controllers=*,-nodeipam >/dev/null

echo "== esperando o Keycloak"
until curl -sf --noproxy '*' --cacert ca.crt --resolve keycloak:8443:127.0.0.1 https://keycloak:8443/realms/master >/dev/null; do sleep 2; done

echo "== realm lumen, cliente kubernetes (público + PKCE), grupo k8s-admins, usuário albert"
KC="docker exec e2e-keycloak /opt/keycloak/bin/kcadm.sh"
$KC config credentials --server http://localhost:8080 --realm master --user admin --password admin
$KC create realms -s realm=lumen -s enabled=true -s accessTokenLifespan=90
$KC create clients -r lumen -s clientId=kubernetes -s publicClient=true -s standardFlowEnabled=true \
  -s 'redirectUris=["http://localhost:8000","http://localhost:8000/*"]' -s 'attributes={"pkce.code.challenge.method":"S256"}'
GS=$($KC create client-scopes -r lumen -s name=groups -s protocol=openid-connect -i)
$KC create "client-scopes/$GS/protocol-mappers/models" -r lumen -s name=groups -s protocol=openid-connect \
  -s protocolMapper=oidc-group-membership-mapper \
  -s 'config={"claim.name":"groups","full.path":"false","id.token.claim":"true","access.token.claim":"true"}'
CID=$($KC get clients -r lumen -q clientId=kubernetes --fields id --format csv --noquotes | tail -1)
$KC update "clients/$CID/default-client-scopes/$GS" -r lumen
GID=$($KC create groups -r lumen -s name=k8s-admins -i)
UID_A=$($KC create users -r lumen -s username=albert -s enabled=true -s email=albert@example.com -s emailVerified=true -s firstName=Albert -s lastName=Teste -i)
$KC set-password -r lumen --username albert --new-password 'Senha!123'
$KC update "users/$UID_A/groups/$GID" -r lumen -s realm=lumen -s userId="$UID_A" -s groupId="$GID" -n

echo "== RBAC e dados de exemplo"
K="kubectl --kubeconfig $W/admin.kubeconfig"
until $K get --raw /readyz >/dev/null 2>&1; do sleep 2; done
$K create clusterrolebinding oidc-admins --clusterrole=cluster-admin --group=oidc:k8s-admins
$K create ns dev && $K create ns prod
$K -n dev create deployment api --image=nginx:1.27 --replicas=3
$K -n dev expose deployment api --port=80
$K -n prod create cronjob backup --image=busybox --schedule="0 3 * * *" -- echo backup
$K apply -f - <<'CRD'
apiVersion: apiextensions.k8s.io/v1
kind: CustomResourceDefinition
metadata: {name: widgets.example.com}
spec:
  group: example.com
  scope: Namespaced
  names: {plural: widgets, singular: widget, kind: Widget}
  versions:
  - {name: v1, served: true, storage: true, schema: {openAPIV3Schema: {type: object, x-kubernetes-preserve-unknown-fields: true}}}
CRD

echo
echo "Pronto. Adicione '127.0.0.1 keycloak' ao /etc/hosts (ou o IP 172.30.0.12 no Linux)."
echo "Usuário: albert / Senha!123. CA do Keycloak: $W/ca.crt"
echo "Teste automático: E2E_DIR=$W cargo run --example e2e_keycloak --manifest-path src-tauri/Cargo.toml"
