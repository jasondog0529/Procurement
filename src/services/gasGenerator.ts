/**
 * @file src/services/gasGenerator.ts
 * @description Google Apps Script (GAS) 採購與核銷期限推播機器人程式碼生成器。
 * 產出可直接貼入 Google Sheet 指令碼編輯器執行之腳本，支援每日定時透過 Telegram Bot / LINE Messaging API 發送逾期預警。
 */
export interface BotConfig {
  platform: 'telegram' | 'line';
  telegramToken: string;
  telegramChatId: string;
  lineAccessToken: string;
  lineUserId: string;
  alertHour: number; // e.g. 9
  spreadsheetId: string;
  sendOnWeekend: boolean;
  overdueEmoji: string;
  warningEmoji: string;
}

export function generateGasCode(config: BotConfig): string {
  const isTg = config.platform === 'telegram';
  const sheetIdStr = config.spreadsheetId || 'YOUR_SPREADSHEET_ID_HERE';

  if (isTg) {
    return `/**
 * 政府採購法定期程自動提醒機器人 - Google Apps Script (Telegram 版)
 * 自動讀取 Google Sheet 總控庫，每日上午 ${config.alertHour}:00 發送即將到期與逾期警示
 */

const CONFIG = {
  // Telegram Bot Token (向 @BotFather 申請)
  TELEGRAM_BOT_TOKEN: '${config.telegramToken || "YOUR_TELEGRAM_BOT_TOKEN"}',
  // 您的 Telegram Chat ID (個人或採購工作群組)
  TELEGRAM_CHAT_ID: '${config.telegramChatId || "YOUR_CHAT_ID"}',
  // 採購總控 Google Sheet ID
  SPREADSHEET_ID: '${sheetIdStr}',
  TIMELINE_SHEET_NAME: 'Case_Timeline',
  // 週末是否發送提醒
  SEND_ON_WEEKEND: ${config.sendOnWeekend}
};

/**
 * 每日定時觸發主函數 (建議在 GAS 設定每日上午 9:00 觸發)
 */
function checkProcurementDeadlinesAndNotify() {
  const today = new Date();
  const dayOfWeek = today.getDay(); // 0 is Sunday, 6 is Saturday
  if (!CONFIG.SEND_ON_WEEKEND && (dayOfWeek === 0 || dayOfWeek === 6)) {
    Logger.log('週末暫停推播通知');
    return;
  }

  const ss = SpreadsheetApp.openById(CONFIG.SPREADSHEET_ID);
  const sheet = ss.getSheetByName(CONFIG.TIMELINE_SHEET_NAME);
  if (!sheet) {
    Logger.log('找不到工作表: ' + CONFIG.TIMELINE_SHEET_NAME);
    return;
  }

  const data = sheet.getDataRange().getValues();
  if (data.length <= 1) return; // 空白或僅有標題列

  // 標題索引：[0]案號 [1]案名 [2]節點代碼 [3]節點名稱 [4]所屬階段 [5]是否啟用 [6]預定期限 [7]實際完成日 [8]警示天數 [9]狀態 [10]法規
  const todayZero = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  let alertMessages = [];

  for (let i = 1; i < data.length; i++) {
    const row = data[i];
    const caseNumber = row[0];
    const caseName = row[1];
    const nodeCode = row[2];
    const nodeName = row[3];
    const isEnabled = String(row[5]).trim();
    const targetDateRaw = row[6];
    const actualDate = String(row[7]).trim();
    const alertDays = Number(row[8]) || 7;
    const legalRef = row[10] || '';

    // 條件：必須為啟用，且尚未實際完成
    if (isEnabled !== '是' || actualDate !== '') {
      continue;
    }

    if (!targetDateRaw) continue;
    const targetDate = new Date(targetDateRaw);
    const targetZero = new Date(targetDate.getFullYear(), targetDate.getMonth(), targetDate.getDate());
    
    // 計算剩餘天數 (預定日 - 今天)
    const diffTime = targetZero.getTime() - todayZero.getTime();
    const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));

    const dateFormatted = Utilities.formatDate(targetZero, 'GMT+8', 'yyyy/MM/dd');

    // 判斷是否逾期或達到提前警示天數
    if (diffDays < 0) {
      // 已逾期
      alertMessages.push(
        \`${config.overdueEmoji}【‼️法定逾期警示】\\n\` +
        \`📁 案號：\${caseNumber}\\n\` +
        \`📌 案名：\${caseName}\\n\` +
        \`⚠️ 延宕節點：\${nodeCode} \${nodeName}\\n\` +
        \`📅 法定期限：\${dateFormatted} (已逾期 \${Math.abs(diffDays)} 天)\\n\` +
        \`⚖️ 法定依據：\${legalRef}\\n\` +
        \`💡 請儘速簽准展延、驗收或發函催告廠商，避免審計稽核缺失！\`
      );
    } else if (diffDays <= alertDays) {
      // 即將到期
      alertMessages.push(
        \`${config.warningEmoji}【🔔政府採購期程即時提醒】\\n\` +
        \`📁 案號：\${caseNumber}\\n\` +
        \`📌 案名：\${caseName}\\n\` +
        \`⚠️ 當前節點：\${nodeCode} \${nodeName}\\n\` +
        \`📅 預定期限：\${dateFormatted} (剩餘 \${diffDays} 天)\\n\` +
        \`⚖️ 法定依據：\${legalRef}\\n\` +
        \`💡 請確認相關公文簽呈、會議紀錄或初驗/驗收準備程序。\`
      );
    }
  }

  if (alertMessages.length === 0) {
    Logger.log('今日無即將到期或逾期採購節點。');
    return;
  }

  // 發送 Telegram 訊息
  const fullText = \`🏢【政府採購總控每日晨報】\\n今日有 \${alertMessages.length} 個關鍵節點需追蹤：\\n\\n\` + alertMessages.join('\\n---------------------------\\n\\n');
  sendTelegramMessage(fullText);
}

function sendTelegramMessage(text) {
  const url = 'https://api.telegram.org/bot' + CONFIG.TELEGRAM_BOT_TOKEN + '/sendMessage';
  const payload = {
    chat_id: CONFIG.TELEGRAM_CHAT_ID,
    text: text,
    parse_mode: 'HTML'
  };

  const options = {
    method: 'post',
    contentType: 'application/json',
    payload: JSON.stringify(payload),
    muteHttpExceptions: true
  };

  try {
    const response = UrlFetchApp.fetch(url, options);
    Logger.log('Telegram 發送結果: ' + response.getContentText());
  } catch (e) {
    Logger.log('發送 Telegram 訊息失敗: ' + e.toString());
  }
}

/**
 * 手動設定每日上午 9:00 定時觸發器 (執行一次即可)
 */
function createDailyTrigger() {
  // 清除舊觸發器避免重複
  const triggers = ScriptApp.getProjectTriggers();
  triggers.forEach(t => ScriptApp.deleteTrigger(t));

  ScriptApp.newTrigger('checkProcurementDeadlinesAndNotify')
    .timeBased()
    .atHour(${config.alertHour})
    .everyDays(1)
    .create();

  Logger.log('每日上午 ${config.alertHour}:00 觸發器已設定完成！');
}
`;
  } else {
    return `/**
 * 政府採購法定期程自動提醒機器人 - Google Apps Script (LINE Messaging API 版)
 * 自動讀取 Google Sheet 總控庫，每日上午 ${config.alertHour}:00 發送即將到期與逾期警示
 */

const CONFIG = {
  // LINE Official Account Channel Access Token
  LINE_CHANNEL_ACCESS_TOKEN: '${config.lineAccessToken || "YOUR_LINE_CHANNEL_ACCESS_TOKEN"}',
  // 接收訊息之 LINE User ID 或 Group ID
  LINE_USER_ID: '${config.lineUserId || "YOUR_LINE_USER_OR_GROUP_ID"}',
  // 採購總控 Google Sheet ID
  SPREADSHEET_ID: '${sheetIdStr}',
  TIMELINE_SHEET_NAME: 'Case_Timeline',
  // 週末是否發送提醒
  SEND_ON_WEEKEND: ${config.sendOnWeekend}
};

/**
 * 每日定時觸發主函數
 */
function checkProcurementDeadlinesAndNotify() {
  const today = new Date();
  const dayOfWeek = today.getDay();
  if (!CONFIG.SEND_ON_WEEKEND && (dayOfWeek === 0 || dayOfWeek === 6)) {
    Logger.log('週末暫停推播通知');
    return;
  }

  const ss = SpreadsheetApp.openById(CONFIG.SPREADSHEET_ID);
  const sheet = ss.getSheetByName(CONFIG.TIMELINE_SHEET_NAME);
  if (!sheet) return;

  const data = sheet.getDataRange().getValues();
  if (data.length <= 1) return;

  const todayZero = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  let alertMessages = [];

  for (let i = 1; i < data.length; i++) {
    const row = data[i];
    const caseNumber = row[0];
    const caseName = row[1];
    const nodeCode = row[2];
    const nodeName = row[3];
    const isEnabled = String(row[5]).trim();
    const targetDateRaw = row[6];
    const actualDate = String(row[7]).trim();
    const alertDays = Number(row[8]) || 7;
    const legalRef = row[10] || '';

    if (isEnabled !== '是' || actualDate !== '') continue;
    if (!targetDateRaw) continue;

    const targetDate = new Date(targetDateRaw);
    const targetZero = new Date(targetDate.getFullYear(), targetDate.getMonth(), targetDate.getDate());
    const diffTime = targetZero.getTime() - todayZero.getTime();
    const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));
    const dateFormatted = Utilities.formatDate(targetZero, 'GMT+8', 'yyyy/MM/dd');

    if (diffDays < 0) {
      alertMessages.push(
        \`${config.overdueEmoji}【‼️法定逾期警示】\\n\` +
        \`📁 案號：\${caseNumber}\\n\` +
        \`📌 案名：\${caseName}\\n\` +
        \`⚠️ 延宕節點：\${nodeCode} \${nodeName}\\n\` +
        \`📅 法定期限：\${dateFormatted} (已逾期 \${Math.abs(diffDays)} 天)\\n\` +
        \`⚖️ 依據：\${legalRef}\\n\` +
        \`💡 請儘速簽准展延、驗收或發函催告廠商！\`
      );
    } else if (diffDays <= alertDays) {
      alertMessages.push(
        \`${config.warningEmoji}【🔔採購期程即時提醒】\\n\` +
        \`📁 案號：\${caseNumber}\\n\` +
        \`📌 案名：\${caseName}\\n\` +
        \`⚠️ 當前節點：\${nodeCode} \${nodeName}\\n\` +
        \`📅 預定期限：\${dateFormatted} (剩餘 \${diffDays} 天)\\n\` +
        \`⚖️ 依據：\${legalRef}\\n\` +
        \`💡 請確認相關公文簽呈或初驗/驗收準備。\`
      );
    }
  }

  if (alertMessages.length === 0) return;

  const fullText = \`🏢【政府採購每日期程快訊】\\n共有 \${alertMessages.length} 個關鍵節點需注意：\\n\\n\` + alertMessages.join('\\n---------------------------\\n\\n');
  sendLinePushMessage(fullText);
}

function sendLinePushMessage(text) {
  const url = 'https://api.line.me/v2/bot/message/push';
  const payload = {
    to: CONFIG.LINE_USER_ID,
    messages: [{ type: 'text', text: text }]
  };

  const options = {
    method: 'post',
    contentType: 'application/json',
    headers: {
      'Authorization': 'Bearer ' + CONFIG.LINE_CHANNEL_ACCESS_TOKEN
    },
    payload: JSON.stringify(payload),
    muteHttpExceptions: true
  };

  try {
    const res = UrlFetchApp.fetch(url, options);
    Logger.log('LINE 發送結果: ' + res.getContentText());
  } catch (e) {
    Logger.log('發送 LINE 訊息失敗: ' + e.toString());
  }
}

function createDailyTrigger() {
  const triggers = ScriptApp.getProjectTriggers();
  triggers.forEach(t => ScriptApp.deleteTrigger(t));

  ScriptApp.newTrigger('checkProcurementDeadlinesAndNotify')
    .timeBased()
    .atHour(${config.alertHour})
    .everyDays(1)
    .create();

  Logger.log('每日上午 ${config.alertHour}:00 LINE 提醒觸發器已建立！');
}
`;
  }
}
