/**
 * @file src/services/googleFormsService.ts
 * @description Google Forms API 廠商履約里程碑提報表單自動產製服務。
 * 自動建立廠商線上回報單並移動至該採購案的「04_契約履約」雲端硬碟子目錄（具防重複檢查）。
 */
import { ProcurementCase } from '../types/procurement';
import {
  DriveFolderPermissionOptions,
  ensureCaseSubfolder,
  findFileInFolder
} from './googleDriveService';

export interface FormCreationResult {
  formId: string;
  formUrl: string;
  responderUri: string;
  title: string;
  alreadyExists?: boolean;
  targetSubfolderName?: string;
  caseFolderId?: string;
  caseFolderUrl?: string;
}

/**
 * Creates a vendor milestone reporting and acceptance inspection intake form using Google Forms API,
 * placed inside the 📁 04_契約履約 subfolder, and skips creation if a form with the same title already exists.
 */
export async function createProcurementVendorForm(
  caseItem: ProcurementCase,
  accessToken: string,
  sharedRootFolderId?: string,
  driveOptions?: DriveFolderPermissionOptions
): Promise<FormCreationResult> {
  if (!accessToken) throw new Error('缺少 Google 授權憑證');

  const title = `【${caseItem.caseNumber}】${caseItem.caseName} - 廠商里程碑提報暨竣工報驗單`;
  const targetSubfolderKey = '04_契約履約';

  // 1. Ensure target stage subfolder exists in Drive
  const targetSubfolder = await ensureCaseSubfolder(
    caseItem.caseNumber,
    caseItem.caseName,
    targetSubfolderKey,
    accessToken,
    caseItem.driveRootFolderId,
    sharedRootFolderId,
    driveOptions
  );

  // 2. Check duplicate
  const existing = await findFileInFolder(title, targetSubfolder.subfolderId, accessToken);
  if (existing) {
    return {
      formId: existing.id,
      formUrl: `https://docs.google.com/forms/d/${existing.id}/edit`,
      responderUri: `https://docs.google.com/forms/d/e/${existing.id}/viewform`,
      title,
      alreadyExists: true,
      targetSubfolderName: targetSubfolder.subfolderName,
      caseFolderId: targetSubfolder.caseFolderId,
      caseFolderUrl: targetSubfolder.caseFolderUrl
    };
  }

  // 3. Create form
  const createRes = await fetch('https://forms.googleapis.com/v1/forms', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      info: {
        title,
        documentTitle: `廠商報驗表單_${caseItem.caseNumber}`
      }
    })
  });

  if (!createRes.ok) {
    const err = await createRes.json().catch(() => ({}));
    throw new Error(`建立 Google Form 失敗: ${err.error?.message || createRes.statusText}`);
  }

  const formData = await createRes.json();
  const formId = formData.formId;
  const responderUri = formData.responderUri || `https://docs.google.com/forms/d/e/${formId}/viewform`;
  const formUrl = `https://docs.google.com/forms/d/${formId}/edit`;

  // 4. Add form questions via batchUpdate
  try {
    const safeFormId = encodeURIComponent(formId.trim());
    await fetch(`https://forms.googleapis.com/v1/forms/${safeFormId}:batchUpdate`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        requests: [
          {
            updateFormInfo: {
              info: {
                description: `本表單為標案「${caseItem.caseName}」（案號：${caseItem.caseNumber}）之廠商進度提報專用管道。請得標廠商（${caseItem.contractorName || '立約廠商'}）依履約進度填報，並檢附相關報告成果雲端連結，以供機關辦理初驗或驗收查驗。`
              },
              updateMask: 'description'
            }
          },
          {
            createItem: {
              item: {
                title: '得標廠商名稱與統一編號',
                questionItem: {
                  question: {
                    required: true,
                    textQuestion: {
                      paragraph: false
                    }
                  }
                }
              },
              location: { index: 0 }
            }
          },
          {
            createItem: {
              item: {
                title: '填報人姓名、職稱與聯絡電話',
                questionItem: {
                  question: {
                    required: true,
                    textQuestion: {
                      paragraph: false
                    }
                  }
                }
              },
              location: { index: 1 }
            }
          },
          {
            createItem: {
              item: {
                title: '本次提報之流程節點',
                questionItem: {
                  question: {
                    required: true,
                    choiceQuestion: {
                      type: 'RADIO',
                      options: [
                        { value: '4-1 開工／啟動工作計畫書提送備查' },
                        { value: '4-2 期中里程碑檢核報告交付' },
                        { value: '4-4 履約期限截止／申報竣工' },
                        { value: '5-1 廠商竣工報驗查驗' },
                        { value: '5-3 缺失改善與複驗報告' },
                        { value: '5-5 結算請款單據寄達通知' }
                      ]
                    }
                  }
                }
              },
              location: { index: 2 }
            }
          },
          {
            createItem: {
              item: {
                title: '成果說明與交付標的清單',
                questionItem: {
                  question: {
                    required: true,
                    textQuestion: {
                      paragraph: true
                    }
                  }
                }
              },
              location: { index: 3 }
            }
          },
          {
            createItem: {
              item: {
                title: '相關附件雲端連結 (Google Drive 或下載連結)',
                questionItem: {
                  question: {
                    required: true,
                    textQuestion: {
                      paragraph: false
                    }
                  }
                }
              },
              location: { index: 4 }
            }
          }
        ]
      })
    });
  } catch (e) {
    console.warn('新增表單題目時發生非致命問題:', e);
  }

  // 5. Move Form into the target stage subfolder
  try {
    await fetch(
      `https://www.googleapis.com/drive/v3/files/${formId}?addParents=${targetSubfolder.subfolderId}&removeParents=root&supportsAllDrives=true`,
      {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${accessToken}` }
      }
    );
  } catch (e) {
    console.warn(`搬移 Form 至 ${targetSubfolder.subfolderName} 失敗:`, e);
  }

  return {
    formId,
    formUrl,
    responderUri,
    title,
    alreadyExists: false,
    targetSubfolderName: targetSubfolder.subfolderName,
    caseFolderId: targetSubfolder.caseFolderId,
    caseFolderUrl: targetSubfolder.caseFolderUrl
  };
}
