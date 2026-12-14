# Firestore 規則佈署方式（給 Ko 的步驟）

> 重要觀念：**AI Studio 按 Publish 只會佈署網頁，不會佈署 Firestore 規則。**
> 規則一定要另外在 Firebase Console 發布，否則程式改好了，線上用的還是舊規則，
> 案件寫入一樣會被擋。

## 這個專案用的資料庫

- 專案：Default Gemini Project（`gen-lang-client-0943620063`）
- Firestore 資料庫：**`ai-studio-1c9ce724-1609-4c03-b109-692140b0ef1d`**（不是 `(default)`）
- 規則檔：這個 repo 根目錄的 `firestore.rules`

## 方式一：Firebase Console 手動貼上（最簡單，建議用這個）

1. 打開 Firebase Console → 專案選 **Default Gemini Project**
2. 左邊點 **Firestore** → 上方資料庫下拉選單選
   `ai-studio-1c9ce724-1609-4c03-b109-692140b0ef1d`
3. 上方分頁點 **規則**（不是「資料」）
4. 把這個 repo 裡 `firestore.rules` 的**全部內容**複製，貼進編輯器，覆蓋原本的內容
5. 點 **發布**（Publish），等它顯示發布成功
6. 回到網站，重新整理，登入後按一次「強制同步」，再去 Firestore「資料」頁確認
   `workspaces` → `tfd_telecom_main` 下面出現了 `Case_Master`

## 方式二：Firebase CLI（進階）

```bash
npm install -g firebase-tools
firebase login
firebase deploy --only firestore:rules --project gen-lang-client-0943620063
```

注意：CLI 預設是佈署到 `(default)` 資料庫；這個專案用的是具名資料庫，
所以**請用方式一**，在 Console 裡選對資料庫再發布，才不會發錯地方。

## 2026-12-10 這次修了什麼

- `firestore.rules`：`Case_Master` / `Case_Timeline` / `Payment_Reimbursement`
  的寫入規則，改成每個操作只查一次成員文件（`memberData()`），母案也只查一次。
  舊版一個案件新建最多展開 66 次、更新最多 215 次文件查閱，遠超過
  Firestore 每操作 10 次、每批 20 次的上限，所以所有案件寫入都以
  `Missing or insufficient permissions` 失敗，`Case_Master` 在 Firestore
  裡完全建不起來。權限語意（管理員、承辦人、會計、唯讀的角色與細部權限）
  完全保留，沒有放寬。
- `src/services/firestoreSync.ts`：案件與子集合改為逐筆提交（chunkSize 1），
  單一案件有問題只擋那一筆，不會整批失敗；欄位不合規則時直接拋出具體欄位，
  不再只顯示籠統的權限不足。
- `src/services/firebaseAuth.ts`：移除啟動時對 `test/connection` 的讀取，
  那個路徑在規則裡本來就沒有開放，每次開站都會先吃一次權限錯誤。
- 新增 `firebase.json`：讓規則檔可以用 CLI 佈署。
