# nasdaq100-daily-monitor

面向国内场外美股 QDII 基金投资者的 **纳斯达克 100（NDX）每日 08:20 飞书定时监控推送工具**。

- **纯代码确定性执行**：基于 Node.js（`>= 20`），仅依赖单一轻量库 `undici`，**零大模型调用、不消耗任何智能体额度**。
- **双市场交易日对齐**：仅在国内 A 股交易日（周一~周五且非中国法定节假日，周末调休补班日不运行）北京时间 `08:20` 执行；隔夜美股休市自动静默跳过；周一及国内长假后首个 A 股交易日自动推送假期间最新一次尚未推送的美股收盘。
- **固定首选 + 国内双源自动降级**：每次运行都从 **Nasdaq 官网免费接口**开始（完整桌面浏览器请求头，最多重试 3 次），被拦截、超时或历史表滞后时自动降级到国内免代理直连双备用源：**腾讯财经（`us.NDX`）→ 东方财富（`100.NDX100`）**。
- **客观回撤指标**：按 **近 18 个自然月每日收盘最高水位（Closing High）** 计算最新点位回调幅度，通过飞书自定义机器人推送客观行情富文本卡片（支持 HMAC-SHA256 签名校验）；双源均失败时发送简短异常告警卡片。

---

## 交易日调度口径示例

| 北京时间（08:20） | 国内 A 股是否开市 | 覆盖的美东交易日窗口 | 处理结果 |
| --- | --- | --- | --- |
| 普通周二 ~ 周五 | 是 | 昨日美东（1 天） | 隔夜美股开盘则推送；若隔夜为美股节假日则静默跳过 |
| 普通周一 | 是 | 上周五 ~ 周日 | 推送上周五美股收盘；若上周五为 Good Friday 休市则跳过 |
| 国内长假期间 / 周末 / 调休周末 | 否 | — | 静默不运行 |
| 国内长假后首个 A 股交易日 | 是 | 长假覆盖全部美股交易日 | 推送假期间最新一次尚未推送过的美股收盘 |

---

## 部署方式一：Docker Compose（推荐 Linux / 群晖 / 飞牛 NAS / Portainer）

1. 将本仓库上传或克隆到服务器 / NAS 目录。
2. 编辑 [`docker-compose.yml`](./docker-compose.yml) 中的 `environment:` 块（群晖/Portainer GUI 可直接修改，无需依赖 `.env` 文件）：
   - 必填：`FEISHU_WEBHOOK_URL`
   - 可选：`FEISHU_SECRET`（飞书加签密钥）、`MARKET_PROXY_URL`（仅用于 Nasdaq 官网的可选代理；飞书、腾讯财经、东方财富默认走 `NO_PROXY` 国内直连）
3. 构建并后台启动容器：

```bash
docker compose up -d --build
```

常用运维命令：

```bash
# 查看实时日志
docker compose logs -f

# 演练一次（不发飞书、不写状态）
docker compose exec nasdaq100-monitor node src/cli.mjs --dry-run --force

# 验证飞书机器人连通性
docker compose exec nasdaq100-monitor node src/cli.mjs --test-feishu

# 忽略交易日/防重锁强制推送一次
docker compose exec nasdaq100-monitor node src/cli.mjs --force
```

---

## 部署方式二：宿主机 Node.js + Linux Crontab

要求宿主机已安装 **Node.js `>= 20`**：

```bash
# 1. 安装依赖
npm install --omit=dev

# 2. 配置环境变量
cp .env.example .env
# 编辑 .env 填入 FEISHU_WEBHOOK_URL 等配置

# 3. 验证飞书连通性与线上行情抓取演练
npm run test:feishu
npm run dry-run -- --force
```

确认无误后，执行 `crontab -e` 添加每天北京时间 `08:20` 定时任务（若宿主机系统时区不是 `Asia/Shanghai`，请在顶部加 `CRON_TZ=Asia/Shanghai`）：

```cron
CRON_TZ=Asia/Shanghai
20 8 * * * cd /path/to/nasdaq100-daily-monitor && /usr/bin/env node src/cli.mjs --run-once >> /var/log/nasdaq100-monitor.log 2>&1
```

---

## 部署方式三：Linux `systemd` Timer（0 常驻内存，适合轻量云服务器）

本项目在 [`deploy/`](./deploy/) 目录下提供了开箱即用的 `systemd` 单元模板（[`.service`](./deploy/nasdaq100-daily-monitor.service) 与 [`.timer`](./deploy/nasdaq100-daily-monitor.timer)），平时不占用任何后台内存，仅在周一至周五北京时间 `08:20:00` 准点唤醒执行一次：

```bash
# 1. 创建无登录权限服务用户并同步代码到 /opt/nasdaq100-daily-monitor
sudo useradd --system --no-create-home --shell /usr/sbin/nologin ndxmonitor
sudo mkdir -p /opt/nasdaq100-daily-monitor/data
# 拷贝源码后安装生产依赖并配置 .env
cd /opt/nasdaq100-daily-monitor && sudo npm ci --omit=dev
sudo cp .env.example .env && sudo chmod 600 .env
sudo chown -R ndxmonitor:ndxmonitor /opt/nasdaq100-daily-monitor

# 2. 安装并启用 systemd 定时器
sudo cp deploy/nasdaq100-daily-monitor.service deploy/nasdaq100-daily-monitor.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now nasdaq100-daily-monitor.timer

# 3. 查看下次触发时间与运行日志
systemctl list-timers nasdaq100-daily-monitor.timer
journalctl -u nasdaq100-daily-monitor.service -n 50 --no-pager
```

---

## 环境变量说明

| 变量名 | 说明 | 默认值 |
| --- | --- | --- |
| `FEISHU_WEBHOOK_URL` | 飞书自定义机器人 Webhook 地址 | 无（推送必填） |
| `FEISHU_SECRET` | 飞书机器人加签密钥（未开启可留空） | 空 |
| `SCHEDULE_HOUR` / `SCHEDULE_MINUTE` | `--daemon` 模式下每日定时触发的北京时间 | `8` / `20` |
| `MARKET_PROXY_URL` | 请求 Nasdaq 官网的可选 HTTP/HTTPS 代理 | 空（直连） |
| `NO_PROXY` | 不走代理直连的域名列表 | `open.feishu.cn,feishu.cn,gtimg.cn,eastmoney.com,localhost,127.0.0.1` |
| `ALERT_ON_FAILURE` | 双源全部失败时是否推送飞书异常告警卡片 | `true` |
| `COLOR_SCHEME` | 卡片标题栏涨跌配色：`cn`（红涨绿跌）或 `us`（绿涨红跌） | `cn` |
| `CN_EXTRA_HOLIDAYS` | 额外手工指定国内非交易日（逗号分隔 `YYYY-MM-DD`） | 空 |
| `NAS_TIMEOUT_MS` | 单次 HTTP 请求超时（毫秒） | `15000` |
| `LOOKBACK_MONTHS` | 最高水位回溯自然月数 | `18` |
| `NASDAQ_MAX_RETRIES` | Nasdaq 官网首选源最大重试次数 | `3` |
