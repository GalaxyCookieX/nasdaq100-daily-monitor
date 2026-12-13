import { getBjtDateParts } from './calendar.mjs';
import { getConfig } from './config.mjs';
import { buildTestCard, sendFeishuCard } from './feishu.mjs';
import { runDailyCheck } from './runner.mjs';
import { startDaemon } from './scheduler.mjs';

function printHelp() {
  console.log(`纳斯达克 100 每日 8:20 飞书监控推送工具

用法:
  node src/cli.mjs [选项]

选项:
  --run-once         单次执行检查并在必要时推送飞书（默认，适合宿主机 crontab）
  --daemon           常驻定时调度模式，每日北京时间 SCHEDULE_HOUR:SCHEDULE_MINUTE 运行
  --dry-run          仅拉取计算并打印结果与卡片 JSON，不发送飞书、不写入 state.json
  --force            忽略交易日判断与当日防重锁，强制执行一次最新收盘推送
  --date=YYYY-MM-DD  模拟指定北京时间日期运行（配合 --dry-run 可回放节假日/周一逻辑）
  --test-feishu      发送一条飞书连通性测试卡片
  -h, --help         显示此帮助信息
`);
}

function parseArgs(argv) {
  const opts = {
    daemon: false,
    dryRun: false,
    force: false,
    testFeishu: false,
    help: false,
    dateOverride: '',
  };

  for (const arg of argv) {
    if (arg === '--daemon') {
      opts.daemon = true;
    } else if (arg === '--run-once') {
      opts.daemon = false;
    } else if (arg === '--dry-run') {
      opts.dryRun = true;
    } else if (arg === '--force') {
      opts.force = true;
    } else if (arg === '--test-feishu') {
      opts.testFeishu = true;
    } else if (arg === '-h' || arg === '--help') {
      opts.help = true;
    } else if (arg.startsWith('--date=')) {
      opts.dateOverride = arg.slice('--date='.length).trim();
    } else {
      throw new Error(`未知参数: ${arg}`);
    }
  }

  return opts;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    return;
  }

  const config = getConfig();

  if (opts.testFeishu) {
    const card = buildTestCard({
      occurredAtBjt: getBjtDateParts().timestampStr,
    });
    await sendFeishuCard({ card, config });
    console.log('飞书测试卡片发送成功。');
    return;
  }

  if (opts.daemon) {
    startDaemon({ config });
    return;
  }

  const result = await runDailyCheck({
    dryRun: opts.dryRun,
    force: opts.force,
    dateOverride: opts.dateOverride,
    config,
  });

  if (opts.dryRun && result.status === 'dry_run') {
    console.log('\n--- Dry-Run 指标摘要 ---');
    console.log(JSON.stringify(result.metrics, null, 2));
    console.log('\n--- Dry-Run 数据源 ---');
    console.log(JSON.stringify(result.sourceMeta, null, 2));
    console.log('\n--- Dry-Run 飞书卡片 JSON ---');
    console.log(JSON.stringify(result.card, null, 2));
  }
}

main().catch((err) => {
  console.error(`[cli] 执行失败: ${err?.message || err}`);
  process.exit(1);
});
