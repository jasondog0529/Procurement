/**
 * @file src/services/googleSheetsService.ts
 * @description Google Sheets API v4 雙向整合總控庫寫入服務。
 * 建立「視覺化儀表板 → 採購 → 預算 → 核銷 → 異動歷程」六工作表總控進度試算表：
 * 1. Visual_Dashboard（公式即時彙總與原生視覺化圖表：階段分佈、類別結構、經常/資本門執行對比）
 * 2. Case_Master（採購案件主檔與綁定預算科目）
 * 3. Case_Timeline（22 個法定關鍵節點時程細節）
 * 4. Budget_Master（各年度預算額度、去年度對照、動支率與實支使用率）
 * 5. Payment_Reimbursement（履約定期分期計價與15日撥付控管明細）
 * 6. Case_History（採購案件刪除與異動稽核歷程）
 */
import { BudgetItem, CaseHistoryEntry, ProcurementCase } from '../types/procurement';
import { computeBudgetSummary, computeCaseReimbursementStats } from './budgetDefaults';
import { STAGES } from './procurementDefaults';

export interface SheetCreationResult {
  spreadsheetId: string;
  spreadsheetUrl: string;
}

function buildSheetsApiError(status: number, apiMessage: string): Error {
  const lower = apiMessage.toLowerCase();
  if (
    status === 401 ||
    lower.includes('invalid authentication credentials') ||
    lower.includes('expected oauth 2 access token') ||
    lower.includes('unauthenticated')
  ) {
    return new Error(
      'GOOGLE_AUTH_EXPIRED: Google OAuth 授權憑證已過期或失效（單次登入約維持 1 小時），請重新授權 Google 帳號後再試。'
    );
  }
  if (
    status === 403 &&
    (lower.includes('insufficient authentication scopes') || lower.includes('insufficient'))
  ) {
    return new Error(
      'GOOGLE_SCOPE_MISSING: 目前授權缺少 Google Sheets 試算表權限，請重新登入並勾選全部 Google 授權項目。'
    );
  }
  if (
    status === 403 &&
    (lower.includes('has not been used in project') || lower.includes('is disabled'))
  ) {
    return new Error(
      'Google Cloud 專案尚未啟用 Google Sheets API，請至 Google Cloud Console 啟用 Sheets API 後再試。'
    );
  }
  return new Error(apiMessage);
}

/**
 * 產生 Visual_Dashboard 工作表之動態公式彙總表，即時連動 Case_Master 與 Budget_Master。
 */
export function buildVisualDashboardValues(): (string | number)[][] {
  const stageRows = STAGES.map((st, idx) => {
    const rowNum = 11 + idx;
    return [
      st.name,
      `=COUNTIF(Case_Master!M2:M150, A${rowNum})`,
      `=SUMIF(Case_Master!M2:M150, A${rowNum}, Case_Master!F2:F150)`,
      `=SUMIF(Case_Master!M2:M150, A${rowNum}, Case_Master!H2:H150)`
    ];
  });

  const categories = ['勞務', '財物', '工程'];
  const categoryRows = categories.map((cat, idx) => {
    const rowNum = 18 + idx;
    return [
      cat,
      `=COUNTIF(Case_Master!E2:E150, A${rowNum})`,
      `=SUMIF(Case_Master!E2:E150, A${rowNum}, Case_Master!F2:F150)`,
      `=SUMIF(Case_Master!E2:E150, A${rowNum}, Case_Master!H2:H150)`
    ];
  });

  return [
    ['臺北市政府消防局指揮中心電信股 — 採購與預算動態視覺化儀表板', '', '', '即時連動 Case_Master / Budget_Master'],
    ['核心管控指標', '即時數值 / 金額', '比例 / 狀態', '公式來源說明'],
    ['總採購案件數 (件)', '=COUNTA(Case_Master!C2:C150)', '涵蓋全年度進行中與結案案件', '自動計數 Case_Master!C'],
    ['全股可用預算總額 (NTD)', '=SUM(Budget_Master!H2:H150)', '含核定額與流用調整', '自動加總 Budget_Master!H'],
    ['採購案預算總額 (NTD)', '=SUM(Case_Master!F2:F150)', '=IFERROR(B5/B4, 0)', '案件預算佔可用預算動支比'],
    ['累計決標契約總額 (NTD)', '=SUM(Case_Master!G2:G150)', '=IFERROR(B6/B5, 0)', '決標額佔案件預算比'],
    ['累計實支核銷總額 (NTD)', '=SUM(Case_Master!H2:H150)', '=IFERROR(B7/B4, 0)', '全年度實支執行率'],
    ['平均案件流程進度 (%)', '=IFERROR(AVERAGE(Case_Master!Q2:Q150), 0)', '22 節點整體完成度', '自動平均 Case_Master!Q'],
    ['', '', '', ''],
    ['採購階段分佈', '案件數(件)', '預算金額(NTD)', '累計核銷(NTD)'],
    ...stageRows,
    ['', '', '', ''],
    ['採購類別分析', '案件數(件)', '預算金額(NTD)', '累計核銷(NTD)'],
    ...categoryRows,
    ['', '', '', ''],
    ['門別預算執行彙總', '可用預算(NTD)', '採購動支(NTD)', '實支核銷(NTD)'],
    ['經常門', '=SUMIF(Budget_Master!D2:D150, A23, Budget_Master!H2:H150)', '=SUMIF(Budget_Master!D2:D150, A23, Budget_Master!K2:K150)', '=SUMIF(Budget_Master!D2:D150, A23, Budget_Master!M2:M150)'],
    ['資本門', '=SUMIF(Budget_Master!D2:D150, A24, Budget_Master!H2:H150)', '=SUMIF(Budget_Master!D2:D150, A24, Budget_Master!K2:K150)', '=SUMIF(Budget_Master!D2:D150, A24, Budget_Master!M2:M150)']
  ];
}

const CASE_HISTORY_HEADERS = [
  '異動時間',
  '作業類型',
  '會計年度',
  '預算科目代碼',
  '採購案號',
  '採購名稱',
  '採購類別',
  '預算金額(NTD)',
  '決標金額(NTD)',
  '已核銷金額(NTD)',
  '刪除前階段',
  '得標廠商',
  'Google Drive 清理狀態',
  '操作人員',
  '異動說明備註'
];

function formatCaseHistoryRow(entry: CaseHistoryEntry): (string | number)[] {
  const actionLabel =
    entry.action === 'deleted' ? '刪除採購案' : entry.action === 'created' ? '新增採購案' : '異動採購案';
  return [
    entry.rocDateTime,
    actionLabel,
    entry.fiscalYear || 115,
    entry.budgetCode || '未綁定',
    entry.caseNumber,
    entry.caseName,
    entry.category,
    entry.budgetAmount,
    entry.awardAmount ?? '未決標',
    entry.reimbursedAmount,
    entry.lastStageName,
    entry.contractorName || '未確定',
    entry.driveCleanupStatus,
    entry.operatorEmail || '本機承辦人',
    entry.note || ''
  ];
}

/**
 * 從 Google Sheets 網址擷取 spreadsheetId
 */
export function extractSpreadsheetIdFromUrl(url?: string): string | null {
  if (!url) return null;
  const match = url.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
  return match ? match[1] : null;
}

/**
 * 在使用者的 Google Drive 中建立完整 6 工作表（含 Visual_Dashboard 動態圖表）採購、預算與歷程總控試算表
 */
export async function createProcurementSpreadsheet(
  cases: ProcurementCase[],
  accessToken: string,
  parentFolderId?: string,
  budgets: BudgetItem[] = [],
  caseHistory: CaseHistoryEntry[] = []
): Promise<SheetCreationResult> {
  if (!accessToken) throw new Error('缺少 Google 授權憑證');

  const title = `📊 消防局電信股_採購預算核銷總控庫`;

  // 1. 建立試算表與 6 個標準工作表頁籤（Visual_Dashboard 置於首頁）
  const createRes = await fetch('https://sheets.googleapis.com/v4/spreadsheets', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      properties: { title },
      sheets: [
        {
          properties: {
            sheetId: 5,
            index: 0,
            title: 'Visual_Dashboard',
            gridProperties: { rowCount: 60, columnCount: 22 }
          }
        },
        {
          properties: {
            sheetId: 0,
            index: 1,
            title: 'Case_Master',
            gridProperties: { rowCount: 150, columnCount: 20, frozenRowCount: 1 }
          }
        },
        {
          properties: {
            sheetId: 1,
            index: 2,
            title: 'Case_Timeline',
            gridProperties: { rowCount: 500, columnCount: 15, frozenRowCount: 1 }
          }
        },
        {
          properties: {
            sheetId: 2,
            index: 3,
            title: 'Budget_Master',
            gridProperties: { rowCount: 150, columnCount: 18, frozenRowCount: 1 }
          }
        },
        {
          properties: {
            sheetId: 3,
            index: 4,
            title: 'Payment_Reimbursement',
            gridProperties: { rowCount: 500, columnCount: 15, frozenRowCount: 1 }
          }
        },
        {
          properties: {
            sheetId: 4,
            index: 5,
            title: 'Case_History',
            gridProperties: { rowCount: 300, columnCount: 15, frozenRowCount: 1 }
          }
        }
      ]
    })
  });

  if (!createRes.ok) {
    const err = await createRes.json().catch(() => ({}));
    throw buildSheetsApiError(
      createRes.status,
      err.error?.message || createRes.statusText || 'Sheets API 呼叫失敗'
    );
  }

  const sheetData = await createRes.json();
  const spreadsheetId = sheetData.spreadsheetId;
  const spreadsheetUrl = sheetData.spreadsheetUrl || `https://docs.google.com/spreadsheets/d/${spreadsheetId}/edit`;

  // 2. 準備 Case_Master 資料列
  const masterHeaders = [
    '會計年度',
    '歸屬預算科目代碼',
    '採購案號',
    '採購名稱',
    '採購類別',
    '預算金額(NTD)',
    '決標金額(NTD)',
    '累計已核銷金額(NTD)',
    '核銷執行率(%)',
    '得標廠商',
    '廠商聯絡方式',
    '案件資料夾連結',
    '目前階段',
    '下一個截止節點',
    '預計截止日',
    '距離天數',
    '流程完成度(%)',
    '招標/決標方式',
    '跨年度/母案來源',
    '後續擴充(22-1-7)與期程'
  ];

  const masterRows = cases.map(c => {
    const linkedBudget = budgets.find(b => b.id === c.budgetItemId);
    const billingStats = computeCaseReimbursementStats(c);
    const sourceLabel = c.isCarryover
      ? `跨年度轉入(原${c.sourceFiscalYear || ''}年${c.parentCaseNumber ? ` / ${c.parentCaseNumber}` : ''})`
      : c.parentCaseNumber
        ? `衍生自母案 ${c.parentCaseNumber}`
        : '本年度新案';
    const followOnStatusMap: Record<string, string> = {
      planned: '保留擴充規劃中',
      in_progress: '後續擴充履約中',
      completed: '後續擴充已結案',
      waived: '不予擴充'
    };
    const followOnLabel = c.followOnExpansion?.enabled
      ? `${followOnStatusMap[c.followOnExpansion.status] || '已規劃'}${
          c.followOnExpansion.expansionAmount
            ? ` / NT$${c.followOnExpansion.expansionAmount.toLocaleString()}`
            : ''
        }${
          c.followOnExpansion.expansionPeriodStart || c.followOnExpansion.expansionPeriodEnd
            ? ` (${c.followOnExpansion.expansionPeriodStart || ''}~${c.followOnExpansion.expansionPeriodEnd || ''})`
            : ''
        }`
      : '無';
    return [
      c.fiscalYear || 115,
      linkedBudget?.budgetCode || '未綁定',
      c.caseNumber,
      c.caseName,
      c.category,
      c.budgetAmount,
      c.awardAmount || '待決標',
      billingStats.totalReimbursed,
      `${billingStats.reimbursementRate}%`,
      c.contractorName || '未確定',
      c.contractorContact || '',
      c.driveRootFolderUrl || '',
      c.currentStageName,
      c.nextDeadlineNode || '',
      c.nextDeadlineDate || '',
      c.daysRemaining !== undefined ? c.daysRemaining : '',
      `${c.progressPercentage}%`,
      `${c.tenderMethod} / ${c.awardMethod}`,
      sourceLabel,
      followOnLabel
    ];
  });

  // 3. 準備 Case_Timeline 資料列
  const timelineHeaders = [
    '關聯案號',
    '採購名稱',
    '流程階段代碼',
    '流程節點名稱',
    '所屬階段',
    '是否啟用',
    '法定/預定期限',
    '實際完成日',
    '警示提前天數',
    '進度狀態',
    '法定依據',
    '階段說明',
    '雲端目錄'
  ];

  const timelineRows: any[][] = [];
  cases.forEach(c => {
    c.nodes.forEach(n => {
      timelineRows.push([
        c.caseNumber,
        c.caseName,
        n.code,
        n.name,
        n.stageName,
        n.isEnabled ? '是' : '否(略過)',
        n.targetDate,
        n.actualDate || '',
        n.alertDaysAhead,
        n.status === 'completed'
          ? '已完成'
          : n.status === 'skipped'
          ? '已略過'
          : n.status === 'overdue'
          ? '已逾期'
          : n.status === 'upcoming'
          ? '即將到期'
          : '進行中',
        n.legalReference,
        n.description,
        n.driveSubfolderName || ''
      ]);
    });
  });

  // 4. 準備 Budget_Master 資料列
  const budgetHeaders = [
    '會計年度',
    '預算科目代碼',
    '預算項目名稱',
    '門別',
    '用途別科目',
    '法定核定額(NTD)',
    '流用調整(NTD)',
    '可用預算總額(NTD)',
    '去年核定額(NTD)',
    '去年實支額(NTD)',
    '採購動支佔用(NTD)',
    '發包標餘款(NTD)',
    '實支核銷總額(NTD)',
    '尚可新動支餘額(NTD)',
    '發包動支率(%)',
    '預算實支使用率(%)',
    '關聯採購案數',
    '備註說明'
  ];

  const budgetRows = budgets.map(b => {
    const s = computeBudgetSummary(b, cases);
    return [
      b.fiscalYear,
      b.budgetCode,
      b.subjectName,
      b.accountType,
      b.budgetSource,
      b.approvedAmount,
      b.adjustedAmount,
      s.totalBudget,
      b.lastYearApproved || 0,
      b.lastYearExecuted || 0,
      s.committedAmount,
      s.contractSavings,
      s.reimbursedAmount,
      s.remainingAvailable,
      `${s.commitRate}%`,
      `${s.executionRate}%`,
      s.linkedCases.length,
      b.notes || ''
    ];
  });

  // 5. 準備 Payment_Reimbursement 資料列
  const paymentHeaders = [
    '會計年度',
    '採購案號',
    '採購名稱',
    '歸屬預算代碼',
    '付款週期',
    '期別序號',
    '期別說明',
    '預定查驗日',
    '契約應付(NTD)',
    '憑證送達日',
    '15日法定付款限',
    '核銷撥付日',
    '實支核銷(NTD)',
    '傳票/憑證字號',
    '核銷狀態'
  ];

  const paymentRows: any[][] = [];
  cases.forEach(c => {
    const linkedBudget = budgets.find(b => b.id === c.budgetItemId);
    (c.installments || []).forEach(inst => {
      paymentRows.push([
        c.fiscalYear || 115,
        c.caseNumber,
        c.caseName,
        linkedBudget?.budgetCode || '未綁定',
        c.paymentFrequency || 'once',
        inst.periodIndex,
        inst.periodLabel,
        inst.dueDate,
        inst.plannedAmount,
        inst.invoiceReceivedDate || '',
        inst.statutoryPayDeadline || '',
        inst.reimbursedDate || '',
        inst.reimbursedAmount,
        inst.voucherNo || '',
        inst.status === 'paid'
          ? '已核銷撥付'
          : inst.status === 'reimbursing'
          ? '審核撥付中'
          : inst.status === 'pending_review'
          ? '待查驗請款'
          : '尚未到期'
      ]);
    });
  });

  // 6. 準備 Case_History 歷程資料列與 Visual_Dashboard 公式彙總表
  const historyRows = caseHistory.map(formatCaseHistoryRow);
  const visualDashboardRows = buildVisualDashboardValues();

  // 7. 批次寫入六個工作表
  const updateRes = await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}/values:batchUpdate`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        valueInputOption: 'USER_ENTERED',
        data: [
          {
            range: 'Visual_Dashboard!A1:D24',
            values: visualDashboardRows
          },
          {
            range: 'Case_Master!A1:T',
            values: [masterHeaders, ...masterRows]
          },
          {
            range: 'Case_Timeline!A1:M',
            values: [timelineHeaders, ...timelineRows]
          },
          {
            range: 'Budget_Master!A1:R',
            values: [budgetHeaders, ...budgetRows]
          },
          {
            range: 'Payment_Reimbursement!A1:O',
            values: [paymentHeaders, ...paymentRows]
          },
          {
            range: 'Case_History!A1:O',
            values: [CASE_HISTORY_HEADERS, ...historyRows]
          }
        ]
      })
    }
  );

  if (!updateRes.ok) {
    console.warn('寫入表格資料出現非致命錯誤，但試算表已建立');
  }

  // 7-B. 為 Visual_Dashboard 加上原生動態視覺化圖表與排版格式（非致命）
  try {
    await fetch(
      `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}:batchUpdate`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          requests: [
            {
              updateDimensionProperties: {
                range: { sheetId: 5, dimension: 'COLUMNS', startIndex: 0, endIndex: 1 },
                properties: { pixelSize: 230 },
                fields: 'pixelSize'
              }
            },
            {
              updateDimensionProperties: {
                range: { sheetId: 5, dimension: 'COLUMNS', startIndex: 1, endIndex: 4 },
                properties: { pixelSize: 155 },
                fields: 'pixelSize'
              }
            },
            {
              repeatCell: {
                range: { sheetId: 5, startRowIndex: 0, endRowIndex: 1, startColumnIndex: 0, endColumnIndex: 4 },
                cell: {
                  userEnteredFormat: {
                    backgroundColor: { red: 0.11, green: 0.16, blue: 0.29 },
                    textFormat: { bold: true, fontSize: 12, foregroundColor: { red: 1, green: 1, blue: 1 } }
                  }
                },
                fields: 'userEnteredFormat(backgroundColor,textFormat)'
              }
            },
            {
              repeatCell: {
                range: { sheetId: 5, startRowIndex: 4, endRowIndex: 7, startColumnIndex: 2, endColumnIndex: 3 },
                cell: {
                  userEnteredFormat: { numberFormat: { type: 'PERCENT', pattern: '0.0%' } }
                },
                fields: 'userEnteredFormat.numberFormat'
              }
            },
            {
              addChart: {
                chart: {
                  spec: {
                    title: '五大採購階段 預算 vs 累計核銷 (NTD)',
                    basicChart: {
                      chartType: 'COLUMN',
                      legendPosition: 'BOTTOM_LEGEND',
                      headerCount: 1,
                      domains: [
                        {
                          domain: {
                            sourceRange: {
                              sources: [{ sheetId: 5, startRowIndex: 9, endRowIndex: 15, startColumnIndex: 0, endColumnIndex: 1 }]
                            }
                          }
                        }
                      ],
                      series: [
                        {
                          series: {
                            sourceRange: {
                              sources: [{ sheetId: 5, startRowIndex: 9, endRowIndex: 15, startColumnIndex: 2, endColumnIndex: 3 }]
                            }
                          },
                          targetAxis: 'LEFT_AXIS'
                        },
                        {
                          series: {
                            sourceRange: {
                              sources: [{ sheetId: 5, startRowIndex: 9, endRowIndex: 15, startColumnIndex: 3, endColumnIndex: 4 }]
                            }
                          },
                          targetAxis: 'LEFT_AXIS'
                        }
                      ]
                    }
                  },
                  position: {
                    overlayPosition: {
                      anchorCell: { sheetId: 5, rowIndex: 1, columnIndex: 5 },
                      widthPixels: 540,
                      heightPixels: 310
                    }
                  }
                }
              }
            },
            {
              addChart: {
                chart: {
                  spec: {
                    title: '採購類別預算結構佔比',
                    pieChart: {
                      legendPosition: 'RIGHT_LEGEND',
                      pieHole: 0.45,
                      domain: {
                        sourceRange: {
                          sources: [{ sheetId: 5, startRowIndex: 16, endRowIndex: 20, startColumnIndex: 0, endColumnIndex: 1 }]
                        }
                      },
                      series: {
                        sourceRange: {
                          sources: [{ sheetId: 5, startRowIndex: 16, endRowIndex: 20, startColumnIndex: 2, endColumnIndex: 3 }]
                        }
                      }
                    }
                  },
                  position: {
                    overlayPosition: {
                      anchorCell: { sheetId: 5, rowIndex: 1, columnIndex: 12 },
                      widthPixels: 420,
                      heightPixels: 310
                    }
                  }
                }
              }
            },
            {
              addChart: {
                chart: {
                  spec: {
                    title: '經常門 vs 資本門 預算執行對比 (NTD)',
                    basicChart: {
                      chartType: 'COLUMN',
                      legendPosition: 'BOTTOM_LEGEND',
                      headerCount: 1,
                      domains: [
                        {
                          domain: {
                            sourceRange: {
                              sources: [{ sheetId: 5, startRowIndex: 21, endRowIndex: 24, startColumnIndex: 0, endColumnIndex: 1 }]
                            }
                          }
                        }
                      ],
                      series: [
                        {
                          series: {
                            sourceRange: {
                              sources: [{ sheetId: 5, startRowIndex: 21, endRowIndex: 24, startColumnIndex: 1, endColumnIndex: 2 }]
                            }
                          },
                          targetAxis: 'LEFT_AXIS'
                        },
                        {
                          series: {
                            sourceRange: {
                              sources: [{ sheetId: 5, startRowIndex: 21, endRowIndex: 24, startColumnIndex: 2, endColumnIndex: 3 }]
                            }
                          },
                          targetAxis: 'LEFT_AXIS'
                        },
                        {
                          series: {
                            sourceRange: {
                              sources: [{ sheetId: 5, startRowIndex: 21, endRowIndex: 24, startColumnIndex: 3, endColumnIndex: 4 }]
                            }
                          },
                          targetAxis: 'LEFT_AXIS'
                        }
                      ]
                    }
                  },
                  position: {
                    overlayPosition: {
                      anchorCell: { sheetId: 5, rowIndex: 18, columnIndex: 5 },
                      widthPixels: 540,
                      heightPixels: 300
                    }
                  }
                }
              }
            },
            {
              addChart: {
                chart: {
                  spec: {
                    title: '五大採購階段案件件數統計',
                    basicChart: {
                      chartType: 'BAR',
                      legendPosition: 'NONE',
                      headerCount: 1,
                      domains: [
                        {
                          domain: {
                            sourceRange: {
                              sources: [{ sheetId: 5, startRowIndex: 9, endRowIndex: 15, startColumnIndex: 0, endColumnIndex: 1 }]
                            }
                          }
                        }
                      ],
                      series: [
                        {
                          series: {
                            sourceRange: {
                              sources: [{ sheetId: 5, startRowIndex: 9, endRowIndex: 15, startColumnIndex: 1, endColumnIndex: 2 }]
                            }
                          },
                          targetAxis: 'BOTTOM_AXIS'
                        }
                      ]
                    }
                  },
                  position: {
                    overlayPosition: {
                      anchorCell: { sheetId: 5, rowIndex: 18, columnIndex: 12 },
                      widthPixels: 420,
                      heightPixels: 300
                    }
                  }
                }
              }
            }
          ]
        })
      }
    );
  } catch (e) {
    console.warn('建立 Visual_Dashboard 原生圖表時發生非致命錯誤:', e);
  }

  // 8. 若有指定父資料夾，查詢目前 parents 並確實搬移試算表至該 Google Drive 資料夾（確保不留於我的雲端硬碟根目錄）
  if (parentFolderId) {
    try {
      let currentParents: string[] = ['root'];
      const metaParentRes = await fetch(
        `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(spreadsheetId)}?fields=parents&supportsAllDrives=true`,
        {
          headers: { Authorization: `Bearer ${accessToken}` }
        }
      );
      if (metaParentRes.ok) {
        const metaParentData = await metaParentRes.json();
        if (Array.isArray(metaParentData.parents) && metaParentData.parents.length > 0) {
          currentParents = metaParentData.parents;
        }
      }
      const removeList = currentParents.filter((p) => p && p !== parentFolderId);
      const queryParams = new URLSearchParams({
        addParents: parentFolderId,
        supportsAllDrives: 'true',
        fields: 'id,parents'
      });
      if (removeList.length > 0) {
        queryParams.set('removeParents', removeList.join(','));
      }
      const moveRes = await fetch(
        `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(spreadsheetId)}?${queryParams.toString()}`,
        {
          method: 'PATCH',
          headers: { Authorization: `Bearer ${accessToken}` }
        }
      );
      if (!moveRes.ok) {
        const err = await moveRes.json().catch(() => ({}));
        console.warn(
          '搬移 Google Sheet 至指定目錄失敗:',
          err.error?.message || moveRes.statusText
        );
      }
    } catch (e) {
      console.warn('搬移 Google Sheet 至指定目錄失敗:', e);
    }
  }

  return {
    spreadsheetId,
    spreadsheetUrl
  };
}

export interface RecordSheetHistoryResult {
  historyAppended: boolean;
  masterUpdated: boolean;
  spreadsheetUrl: string;
}

/**
 * 刪除採購案件時，即時於既有的 Google Sheet 總控試算表留下刪除歷程：
 * 1. 自動檢查試算表是否已存在「Case_History」工作表，若無（例如舊版 4 工作表試算表）則自動新增並建立表頭。
 * 2. 將本次刪除案件完整快照（案號、案名、金額、預算科目、Drive 清理結果、時間與操作人員）追加寫入「Case_History」。
 * 3. 若「Case_Master」中已有該案號資料列，將其階段欄位標註為「已刪除 (日期 見Case_History)」，確保主表與歷程完全一致。
 */
export async function recordCaseDeletionInSheet(
  spreadsheetId: string,
  entry: CaseHistoryEntry,
  accessToken: string
): Promise<RecordSheetHistoryResult> {
  if (!accessToken) throw new Error('缺少 Google 授權憑證');
  if (!spreadsheetId) throw new Error('缺少 Google Sheet 試算表識別碼');

  const spreadsheetUrl = `https://docs.google.com/spreadsheets/d/${spreadsheetId}/edit`;

  // 1. 讀取現有試算表頁籤資訊
  const metaRes = await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}?fields=sheets.properties(sheetId,title)`,
    {
      headers: { Authorization: `Bearer ${accessToken}` }
    }
  );

  if (!metaRes.ok) {
    const err = await metaRes.json().catch(() => ({}));
    throw buildSheetsApiError(
      metaRes.status,
      `讀取 Google Sheet 結構失敗: ${err.error?.message || metaRes.statusText}`
    );
  }

  const metaData = await metaRes.json();
  const sheetsList: Array<{ properties?: { title?: string } }> = metaData.sheets || [];
  const hasHistoryTab = sheetsList.some((s) => s.properties?.title === 'Case_History');
  const hasMasterTab = sheetsList.some((s) => s.properties?.title === 'Case_Master');

  // 2. 若舊版試算表尚未有 Case_History 頁籤，自動建立頁籤與表頭
  if (!hasHistoryTab) {
    const addTabRes = await fetch(
      `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}:batchUpdate`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          requests: [
            {
              addSheet: {
                properties: {
                  title: 'Case_History',
                  gridProperties: { rowCount: 300, columnCount: 15, frozenRowCount: 1 }
                }
              }
            }
          ]
        })
      }
    );

    if (!addTabRes.ok) {
      const err = await addTabRes.json().catch(() => ({}));
      throw new Error(`建立 Case_History 歷程頁籤失敗: ${err.error?.message || addTabRes.statusText}`);
    }

    await fetch(
      `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/Case_History!A1:O1?valueInputOption=USER_ENTERED`,
      {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          values: [CASE_HISTORY_HEADERS]
        })
      }
    );
  }

  // 3. 追加寫入本筆刪除歷程至 Case_History
  const appendRes = await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/Case_History!A:O:append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        values: [formatCaseHistoryRow(entry)]
      })
    }
  );

  if (!appendRes.ok) {
    const err = await appendRes.json().catch(() => ({}));
    throw new Error(`寫入 Case_History 歷程失敗: ${err.error?.message || appendRes.statusText}`);
  }

  // 4. 在 Case_Master 標記該案為已刪除（保留主表稽核可追溯性，避免帳目憑空消失）
  let masterUpdated = false;
  if (hasMasterTab) {
    try {
      const masterRes = await fetch(
        `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/Case_Master!A2:T300`,
        {
          headers: { Authorization: `Bearer ${accessToken}` }
        }
      );
      if (masterRes.ok) {
        const masterData = await masterRes.json();
        const rows: any[][] = masterData.values || [];
        const dateOnly = entry.rocDateTime.split(' ')[0];

        for (let i = 0; i < rows.length; i++) {
          const rowCaseNum = String(rows[i]?.[2] || '').trim();
          const currentStageCol = String(rows[i]?.[12] || '');
          if (rowCaseNum === entry.caseNumber && !currentStageCol.startsWith('已刪除')) {
            const rowNumber = i + 2;
            const patchRes = await fetch(
              `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/Case_Master!M${rowNumber}:N${rowNumber}?valueInputOption=USER_ENTERED`,
              {
                method: 'PUT',
                headers: {
                  Authorization: `Bearer ${accessToken}`,
                  'Content-Type': 'application/json'
                },
                body: JSON.stringify({
                  values: [[`已刪除 (${dateOnly} 已留存歷程)`, '已移至 Case_History']]
                })
              }
            );
            if (patchRes.ok) {
              masterUpdated = true;
            }
          }
        }
      }
    } catch (e) {
      console.warn('標記 Case_Master 刪除狀態時發生非致命錯誤:', e);
    }
  }

  return {
    historyAppended: true,
    masterUpdated,
    spreadsheetUrl
  };
}

