# 上传并远程执行部署脚本（在 Windows 本机运行）
# 用法：
#   .\deploy.ps1 -Server 1.2.3.4 -User root -Password 'xxxx'
#   .\deploy.ps1 -Server 1.2.3.4 -User ubuntu -Key C:\path\id_rsa -Domain map.example.com
param(
  [Parameter(Mandatory=$true)][string]$Server,
  [string]$User = 'root',
  [int]$Port = 22,
  [string]$Password,
  [string]$Key,
  [string]$Domain
)

$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$app  = Join-Path $here 'world-map-app.tar.gz'
if (-not (Test-Path $app)) { throw "缺少 world-map-app.tar.gz" }

$sshOpts = @('-o','StrictHostKeyChecking=no','-o','UserKnownHostsFile=/dev/null','-p',"$Port")
$scpOpts = @('-o','StrictHostKeyChecking=no','-o','UserKnownHostsFile=/dev/null','-P',"$Port")
if ($Key) { $sshOpts += @('-i',$Key); $scpOpts += @('-i',$Key) }

Write-Host "[1/3] 打包上传 -> ${User}@${Server}:/root/world-map-deploy" -ForegroundColor Cyan
ssh @sshOpts "${User}@${Server}" "mkdir -p /root/world-map-deploy"
$files = @('world-map-app.tar.gz','install.sh','Dockerfile','docker-compose.yml','nginx-world-map.conf','.env.example','.env')
foreach ($f in $files) { scp @scpOpts (Join-Path $here $f) "${User}@${Server}:/root/world-map-deploy/" }

Write-Host "[2/3] 远程安装 Docker/Nginx 并启动" -ForegroundColor Cyan
$extra = if ($Domain) { "--domain $Domain" } else { "" }
$cmd = "sed -i 's/\r$//' /root/world-map-deploy/install.sh; chmod +x /root/world-map-deploy/install.sh; bash /root/world-map-deploy/install.sh $extra"
ssh @sshOpts "${User}@${Server}" $cmd

Write-Host "[3/3] 完成。访问 http://$Server/ ，随后编辑 /opt/world-map/.env 填入高德 Key 并重启。" -ForegroundColor Green
