/**
 * @file src/services/googleCalendarService.ts
 * @description Google Calendar API v3 整合服務。
 * 負責將採購案件進行中之法定節點期限同步寫入使用者的 Google 行事曆，並自動設定提前提醒通知。
 */
import { ProcurementCase } from '../types/procurement';
import { addDays } from './procurementDefaults';

export interface CalendarSyncResult {
  syncedCount: number;
  events: Array<{
    nodeCode: string;
    nodeName: string;
    targetDate: string;
    htmlLink?: string;
  }>;
}

/**
 * Sync active milestone deadlines for a procurement case to primary Google Calendar
 */
export async function syncCaseToCalendar(
  caseItem: ProcurementCase,
  accessToken: string,
  syncOnlyPending: boolean = true
): Promise<CalendarSyncResult> {
  if (!accessToken) throw new Error('缺少 Google 授權憑證');

  // Filter relevant nodes: enabled, has targetDate
  const nodesToSync = caseItem.nodes.filter(n => {
    if (!n.isEnabled || !n.targetDate) return false;
    if (syncOnlyPending && n.status === 'completed') return false;
    return true;
  });

  const createdEvents: CalendarSyncResult['events'] = [];

  for (const node of nodesToSync) {
    const summary = `【採購案法定期程】${caseItem.caseNumber} - ${node.code} ${node.name}`;
    const description = [
      `案號：${caseItem.caseNumber}`,
      `案名：${caseItem.caseName}`,
      `當前階段：${node.stageName}`,
      `節點名稱：${node.name} (${node.code})`,
      `法定依據：${node.legalReference}`,
      `節點說明：${node.description}`,
      `承辦廠商：${caseItem.contractorName || '招標中/未確定'}`,
      `得標/預算金額：NT$ ${(caseItem.awardAmount || caseItem.budgetAmount).toLocaleString()}`,
      `案件目錄：${caseItem.driveRootFolderUrl || '尚未建立雲端資料夾'}`
    ].join('\n');

    // Calendar all-day event format: end date is next day exclusive for date format
    const startDate = node.targetDate;
    const endDate = addDays(startDate, 1);

    const eventPayload = {
      summary,
      description,
      start: {
        date: startDate
      },
      end: {
        date: endDate
      },
      colorId: node.code === '4-4' || node.code === '5-4' ? '11' : '9', // red or blueberry
      reminders: {
        useDefault: false,
        overrides: [
          { method: 'popup', minutes: (node.alertDaysAhead || 7) * 24 * 60 },
          { method: 'popup', minutes: 24 * 60 },
          { method: 'email', minutes: 3 * 24 * 60 }
        ]
      }
    };

    try {
      const res = await fetch('https://www.googleapis.com/calendar/v3/calendars/primary/events', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(eventPayload)
      });

      if (res.ok) {
        const eventData = await res.json();
        createdEvents.push({
          nodeCode: node.code,
          nodeName: node.name,
          targetDate: node.targetDate,
          htmlLink: eventData.htmlLink
        });
      }
    } catch (e) {
      console.warn(`同步節點 ${node.code} 至 Google Calendar 失敗:`, e);
    }
  }

  return {
    syncedCount: createdEvents.length,
    events: createdEvents
  };
}
