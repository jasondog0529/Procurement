/**
 * @file src/services/googleDocsService.ts
 * @description Google Docs API 採購公文範本自動產製服務。
 * 支援產製需求核定簽陳、底價核定單、正式驗收紀錄與結算驗收證明書草稿，並自動歸檔至對應階段子資料夾（含防重覆檢查）。
 */
import { ProcurementCase } from '../types/procurement';
import {
  DriveFolderPermissionOptions,
  ensureCaseSubfolder,
  findFileInFolder
} from './googleDriveService';

export type DocTemplateType = 
  | 'procurement_memo'      // 採購需求核定簽陳 -> 01_需求簽核
  | 'price_floor_memo'      // 底價簽核簽呈 -> 01_需求簽核
  | 'acceptance_record'     // 驗收紀錄與查驗表 -> 05_驗收結案
  | 'settlement_certificate'; // 結算驗收證明書草稿 -> 05_驗收結案

export interface DocCreationResult {
  documentId: string;
  documentUrl: string;
  title: string;
  alreadyExists?: boolean;
  targetSubfolderName?: string;
  caseFolderId?: string;
  caseFolderUrl?: string;
}

export function getTemplateTargetSubfolder(templateType: DocTemplateType): string {
  switch (templateType) {
    case 'procurement_memo':
    case 'price_floor_memo':
      return '01_需求簽核';
    case 'acceptance_record':
    case 'settlement_certificate':
      return '05_驗收結案';
    default:
      return '01_需求簽核';
  }
}

export function getTemplateContent(caseItem: ProcurementCase, templateType: DocTemplateType): { title: string; bodyText: string } {
  const todayStr = new Date().toLocaleDateString('zh-TW', { year: 'numeric', month: 'long', day: 'numeric' });
  const amountStr = (caseItem.awardAmount || caseItem.budgetAmount).toLocaleString();

  switch (templateType) {
    case 'procurement_memo': {
      const title = `【簽陳】辦理「${caseItem.caseName}」採購需求陳核簽`;
      const bodyText = `機關簽稿會核單（簽）

主旨：為辦理「${caseItem.caseName}」（案號：${caseItem.caseNumber}）採購案，簽請核示。

說明：
一、依據：政府採購法相關法規及本機關年度業務推動計畫辦理。
二、採購標的：${caseItem.caseName}，採購類別：${caseItem.category}採購。
三、預算金額：新臺幣 ${caseItem.budgetAmount.toLocaleString()} 元整，經費來源由相關預算項下勻支。
四、招標及決標方式：
    (一) 招標方式：擬依政府採購法規定採「${caseItem.tenderMethod}」辦理。
    (二) 決標原則：擬採「${caseItem.awardMethod}」。
五、檢陳文件：
    (一) 採購規格書草案。
    (二) 廠商詢價單及市場行情參考資料。
    (三) 招標投標須知草案。

擬辦：本案如奉核可，即陳請核定招標文件並上網刊登政府採購公報辦理公告招標。

簽呈日期：${todayStr}
承辦人：
科長/主管：
會辦主計室：
機關首長核示：
`;
      return { title, bodyText };
    }

    case 'price_floor_memo': {
      const title = `【底價表】「${caseItem.caseName}」核定底價簽呈`;
      const bodyText = `機關底價簽陳單

案號：${caseItem.caseNumber}
案名：${caseItem.caseName}
預算金額：新臺幣 ${caseItem.budgetAmount.toLocaleString()} 元整

依據：政府採購法第46條暨其施行細則第52條至第54條規定辦理。

一、廠商報價分析及市場行情：
    依市場詢價及歷史標案價格分析，參考成本分析估算。
二、預估底價建議：新臺幣 ${Math.round(caseItem.budgetAmount * 0.95).toLocaleString()} 元整。
三、請首長或授權人員核定底價：

┌──────────────────────────────────────┐
│  核定底價金額：新臺幣（大寫）_________________元整  │
│  （小寫：NT$ _________________ ）                    │
│                                                      │
│  首長或授權人簽章：__________________ 日期：_______ │
└──────────────────────────────────────┘
`;
      return { title, bodyText };
    }

    case 'acceptance_record': {
      const title = `【驗收紀錄】「${caseItem.caseName}」正式驗收紀錄表`;
      const bodyText = `機關工程/財物/勞務採購驗收紀錄

案號：${caseItem.caseNumber}
案名：${caseItem.caseName}
立約商：${caseItem.contractorName || '______________'}
契約金額：新臺幣 ${amountStr} 元整
履約期限：${caseItem.nextDeadlineDate || '______________'}
驗收日期：${todayStr}
驗收地點：本機關指定會議室/現場

參與人員：
主驗人：
會驗人（業務單位）：
監驗人（主計/政風）：
記錄人：
廠商代表：

驗收結果與查驗紀錄：
一、規格與數量查驗：經主驗人逐項核對契約規格書與廠商交付報告/實體，均符合契約規定。
二、測試結果：系統運作順暢，資安檢測無重大高風險弱點。
三、結論：准予正式驗收合格。
`;
      return { title, bodyText };
    }

    case 'settlement_certificate': {
      const title = `【結算驗收證明書】「${caseItem.caseName}」結算證明書草稿`;
      const bodyText = `政府採購結算驗收證明書（草稿）
依政府採購法施行細則第101條規定填具

標案編號：${caseItem.caseNumber}
標案名稱：${caseItem.caseName}
得標廠商名稱：${caseItem.contractorName || '______________'}
原預算金額：新臺幣 ${caseItem.budgetAmount.toLocaleString()} 元整
契約結算總價：新臺幣 ${amountStr} 元整
開工/啟動日期：${caseItem.createdAt}
申報竣工/完成日期：${todayStr}
履約保證金退還金額：約定履約保證金全額無息退還

驗收結果說明：本案經本機關派員依契約辦理驗收合格，特填具本結算驗收證明書，據以辦理款項撥付。

主辦人員簽章：
主辦課長/主任：
主計主任：
機關長官：
`;
      return { title, bodyText };
    }
  }
}

/**
 * Creates Google Doc memo via Google Docs API placed strictly inside the corresponding
 * stage subfolder (e.g. 01_需求簽核, 05_驗收結案), and skips creation if a file with the
 * exact same title already exists in that directory.
 */
export async function createProcurementDoc(
  caseItem: ProcurementCase,
  templateType: DocTemplateType,
  accessToken: string,
  preferredSubfolderKey?: string,
  sharedRootFolderId?: string,
  driveOptions?: DriveFolderPermissionOptions
): Promise<DocCreationResult> {
  if (!accessToken) throw new Error('缺少 Google 授權憑證');

  const { title, bodyText } = getTemplateContent(caseItem, templateType);
  const targetSubfolderKey = preferredSubfolderKey || getTemplateTargetSubfolder(templateType);

  // 1. Ensure target stage subfolder exists in Google Drive
  const targetSubfolder = await ensureCaseSubfolder(
    caseItem.caseNumber,
    caseItem.caseName,
    targetSubfolderKey,
    accessToken,
    caseItem.driveRootFolderId,
    sharedRootFolderId,
    driveOptions
  );

  // 2. Check if the exact same file already exists in this stage subfolder (Deduplication)
  const existingFile = await findFileInFolder(title, targetSubfolder.subfolderId, accessToken);
  if (existingFile) {
    return {
      documentId: existingFile.id,
      documentUrl: existingFile.webViewLink,
      title,
      alreadyExists: true,
      targetSubfolderName: targetSubfolder.subfolderName,
      caseFolderId: targetSubfolder.caseFolderId,
      caseFolderUrl: targetSubfolder.caseFolderUrl
    };
  }

  // 3. Create document via Docs API
  const createRes = await fetch('https://docs.googleapis.com/v1/documents', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      title
    })
  });

  if (!createRes.ok) {
    const err = await createRes.json().catch(() => ({}));
    throw new Error(`建立 Google Doc 失敗: ${err.error?.message || createRes.statusText}`);
  }

  const docData = await createRes.json();
  const documentId = docData.documentId;
  const documentUrl = `https://docs.google.com/document/d/${documentId}/edit`;

  // 4. Insert formatted memo content
  await fetch(`https://docs.googleapis.com/v1/documents/${documentId}:batchUpdate`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      requests: [
        {
          insertText: {
            location: { index: 1 },
            text: bodyText
          }
        }
      ]
    })
  });

  // 5. Strictly move document into the target stage subfolder (e.g. 📁 01_需求簽核)
  try {
    await fetch(
      `https://www.googleapis.com/drive/v3/files/${documentId}?addParents=${targetSubfolder.subfolderId}&removeParents=root&supportsAllDrives=true`,
      {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${accessToken}` }
      }
    );
  } catch (e) {
    console.warn(`搬移 Doc 至 ${targetSubfolder.subfolderName} 失敗:`, e);
  }

  return {
    documentId,
    documentUrl,
    title,
    alreadyExists: false,
    targetSubfolderName: targetSubfolder.subfolderName,
    caseFolderId: targetSubfolder.caseFolderId,
    caseFolderUrl: targetSubfolder.caseFolderUrl
  };
}

/**
 * 批次 B：以決策表與 1-1 事實表產生的自訂簽呈內容建立 Google Doc。
 * 每次建立新版本（標題加時間戳），不靜默覆蓋既有簽呈；草稿標題由呼叫端標示。
 */
export async function createCustomProcurementDoc(
  caseItem: ProcurementCase,
  title: string,
  bodyText: string,
  accessToken: string,
  sharedRootFolderId?: string,
  driveOptions?: DriveFolderPermissionOptions
): Promise<DocCreationResult> {
  if (!accessToken) throw new Error('缺少 Google 授權憑證');
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const versionedTitle = `${title}（${stamp}）`;
  const targetSubfolder = await ensureCaseSubfolder(
    caseItem.caseNumber,
    caseItem.caseName,
    '01_需求簽核',
    accessToken,
    caseItem.driveRootFolderId,
    sharedRootFolderId,
    driveOptions
  );

  const createRes = await fetch('https://docs.googleapis.com/v1/documents', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ title: versionedTitle })
  });
  if (!createRes.ok) {
    const err = await createRes.json().catch(() => ({}));
    throw new Error(`建立 Google Doc 失敗: ${err.error?.message || createRes.statusText}`);
  }
  const docData = await createRes.json();
  const documentId = docData.documentId;
  const documentUrl = `https://docs.google.com/document/d/${documentId}/edit`;

  const updateRes = await fetch(`https://docs.googleapis.com/v1/documents/${documentId}:batchUpdate`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      requests: [{ insertText: { location: { index: 1 }, text: bodyText } }]
    })
  });
  if (!updateRes.ok) {
    const err = await updateRes.json().catch(() => ({}));
    throw new Error(`寫入 Google Doc 內容失敗: ${err.error?.message || updateRes.statusText}`);
  }

  const moveRes = await fetch(
    `https://www.googleapis.com/drive/v3/files/${documentId}?addParents=${targetSubfolder.subfolderId}&removeParents=root&supportsAllDrives=true`,
    {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${accessToken}` }
    }
  );
  if (!moveRes.ok) {
    const err = await moveRes.json().catch(() => ({}));
    throw new Error(`文件已建立但搬移至 01_需求簽核失敗: ${err.error?.message || moveRes.statusText}（${documentUrl}）`);
  }

  return {
    documentId,
    documentUrl,
    title: versionedTitle,
    alreadyExists: false,
    targetSubfolderName: targetSubfolder.subfolderName,
    caseFolderId: targetSubfolder.caseFolderId,
    caseFolderUrl: targetSubfolder.caseFolderUrl
  };
}
