import { getBjtDateParts } from './calendar.mjs';
import { getConfig } from './config.mjs';
import { runDailyCheck } from './runner.mjs';

function maskWebhook(url) {
  if (!url) {
    return '未配置';
  }
  if (url.length <= 24) {
    return '***';
  }
  return `${url.slice(0, 32)}...${url.slice(-6)}`;
}

/**
 * Lightweight Asia/Shanghai daily scheduler for container daemon mode.
 * Polls every 20s to stay immune to timer drift and container sleep skew.
 */
export function startDaemon({ config = getConfig(), runFn = runDailyCheck } = {}) {
  const targetMinutesOfDay = config.scheduleHour * 60 + config.scheduleMinute;
  const hh = String(config.scheduleHour).padStart(2, '0');
  const mm = String(config.scheduleMinute).padStart(2, '0');

  let lastTriggeredDate = '';
  let running = false;
  let stopped = false;

  console.info(
    `[scheduler] 常驻调度已启动 | 触发时刻=${hh}:${mm} BJT | 代理=${config.marketProxyUrl || '直连'} | Webhook=${maskWebhook(config.feishuWebhookUrl)}`,
  );

  const tick = async () => {
    if (stopped || running) {
      return;
    }
    const nowBjt = getBjtDateParts(new Date());
    const currentMinutesOfDay = nowBjt.hour * 60 + nowBjt.minute;

    // Trigger within a 10-minute grace window from scheduled minute, once per BJT day.
    const inWindow =
      currentMinutesOfDay >= targetMinutesOfDay &&
      currentMinutesOfDay < targetMinutesOfDay + 10;

    if (!inWindow || lastTriggeredDate === nowBjt.dateStr) {
      return;
    }

    lastTriggeredDate = nowBjt.dateStr;
    running = true;
    console.info(`[scheduler] 到达定时窗口 (${nowBjt.timestampStr})，开始执行检查...`);
    try {
      await runFn({ config });
    } catch (err) {
      console.error(`[scheduler] 本轮执行异常: ${err?.message || err}`);
    } finally {
      running = false;
    }
  };

  const timer = setInterval(tick, 20000);
  if (typeof timer.unref === 'function') {
    // Keep event loop alive intentionally in daemon mode
  }

  const shutdown = (signal) => {
    if (stopped) {
      return;
    }
    stopped = true;
    clearInterval(timer);
    console.info(`[scheduler] 收到 ${signal}，正在退出...`);
    process.exit(0);
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));

  return () => {
    stopped = true;
    clearInterval(timer);
  };
}
