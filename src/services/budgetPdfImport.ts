/**
 * @file src/services/budgetPdfImport.ts
 * @description 歲出預算書 PDF 上傳辨識匯入（純前端解析，無需外部 API）。
 *
 * 支援格式：臺北市政府消防局「歲出計畫說明提要與各項費用明細表」
 * （分支計畫 → 一級用途別 → 二級用途別 → 單位/數量/單價/預算數/說明明細列）。
 * 以 pdf.js 擷取文字座標後依欄位位置還原表格結構，並以二級科目小計
 * 驗證明細合計，跨頁截斷時提出警告。
 */

export interface PdfBudgetCandidate {
  /** 暫定代碼 {年度}-{分支}-{一級}-{二級}-{序號}；分支未知時分支段為空字串佔位 */
  budgetCode: string;
  fiscalYear: number;
  branchCode: string;
  branchName: string;
  primaryCode: string;
  primaryName: string;
  secondaryCode: string;
  secondaryName: string;
  subjectName: string;
  accountType: '經常門' | '資本門';
  planPrefix: string;
  unit: string;
  quantity: number;
  unitPrice: number;
  approvedAmount: number;
  notes: string;
}

export interface BudgetPdfParseResult {
  fiscalYear: number;
  planPrefix: string;
  candidates: PdfBudgetCandidate[];
  warnings: string[];
}

const PRIMARY_BY_DIGIT: Record<string, { code: string; name: string }> = {
  '1': { code: '1000', name: '人事費' },
  '2': { code: '2000', name: '業務費' },
  '3': { code: '3000', name: '設備及投資' },
  '4': { code: '4000', name: '獎補助費' }
};

interface TextCell {
  x: number;
  s: string;
}

function parseAmount(raw: string): number {
  const num = Number(String(raw).replace(/,/g, ''));
  return Number.isFinite(num) ? num : 0;
}

function deriveSubjectName(desc: string): string {
  const trimmed = desc.trim();
  if (!trimmed) return '';
  // 取第一句（。之前），再去掉括號補充說明，保留主項目名稱
  const firstSentence = trimmed.split('。')[0].trim();
  const beforeParen = firstSentence.split(/[（(]/)[0].trim();
  const subject = beforeParen.length >= 4 ? beforeParen : firstSentence;
  return subject.length > 60 ? subject.slice(0, 60) : subject;
}

/**
 * 解析歲出明細表 PDF 檔案，回傳可勾選匯入的預算候選項目。
 * pdf.js 以動態載入，避免增加主程式初始載入體積。
 */
export async function parseBudgetPdfFile(file: File): Promise<BudgetPdfParseResult> {
  const [pdfjs, workerModule] = await Promise.all([
    import('pdfjs-dist'),
    import('pdfjs-dist/build/pdf.worker.min.mjs?url')
  ]);
  pdfjs.GlobalWorkerOptions.workerSrc = workerModule.default;

  const data = new Uint8Array(await file.arrayBuffer());
  const doc = await pdfjs.getDocument({ data }).promise;

  // 逐頁擷取文字，依 y 座標分行、x 座標排序
  const allLines: TextCell[][] = [];
  const sideChars: string[] = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
    const textContent = await page.getTextContent();
    const lines: Array<{ y: number; items: TextCell[] }> = [];
    for (const item of textContent.items) {
      if (!('str' in item) || !item.str.trim()) continue;
      const x = item.transform[4];
      const y = item.transform[5];
      if (x < 30) {
        // 左側直書工作計畫名稱（如：消防業務｜消防工作）
        sideChars.push(item.str.trim());
        continue;
      }
      if (x > 560) continue; // 右側直書重複文字
      let line = lines.find(l => Math.abs(l.y - y) <= 2);
      if (!line) {
        line = { y, items: [] };
        lines.push(line);
      }
      line.items.push({ x: Math.round(x), s: item.str.trim() });
    }
    lines.sort((a, b) => b.y - a.y);
    for (const line of lines) {
      line.items.sort((a, b) => a.x - b.x);
      allLines.push(line.items);
    }
  }

  // 工作計畫前綴：直書文字以｜分隔（如 消防業務-消防工作）
  let planPrefix = '消防業務-消防工作';
  const sideText = sideChars.join('');
  const sideMatch = sideText.match(/([^\｜]{2,})｜([^\｜]{2,})/);
  if (sideMatch) {
    planPrefix = `${sideMatch[1].slice(-6)}-${sideMatch[2].slice(0, 6)}`;
  }

  let fiscalYear = 0;
  let branch: { code: string; name: string } | null = null;
  let primary: { code: string; name: string } | null = null;
  let secondary: { code: string; name: string; subtotal: number; seq: number } | null = null;
  const candidates: PdfBudgetCandidate[] = [];
  const subtotals: Array<{
    branchName: string;
    code: string;
    name: string;
    subtotal: number;
  }> = [];
  let current: PdfBudgetCandidate | null = null;
  let currentDesc = '';

  const flushDesc = () => {
    if (current) {
      current.notes = currentDesc.trim();
      current.subjectName = deriveSubjectName(currentDesc);
    }
    current = null;
    currentDesc = '';
  };

  for (const cells of allLines) {
    const text = cells.map(c => c.s).join(' ');
    const first = cells[0];

    const yearMatch = text.match(/中華民國(\d+)年度/);
    if (yearMatch) {
      fiscalYear = Number(yearMatch[1]);
      continue;
    }
    if (
      text.includes('分支計畫及用途別科目') ||
      text.includes('歲出計畫說明提要') ||
      text === '臺北市政府消防局' ||
      /^\d+-\d+ - \d+$/.test(text)
    ) {
      continue;
    }

    // 分支計畫列：08救災救護指揮業務 22,069,000 …
    const branchMatch = first.s.match(/^(\d{2})(\S+)$/);
    if (
      first.x <= 40 &&
      branchMatch &&
      cells.length >= 2 &&
      /^[\d,]+$/.test(cells[1].s.split(' ')[0])
    ) {
      flushDesc();
      branch = { code: branchMatch[1], name: branchMatch[2] };
      primary = null;
      secondary = null;
      continue;
    }

    // 用途別科目列：2000 業務費 / 2009 通訊費
    const categoryMatch = first.s.match(/^(\d{4})\s+(\S+)$/);
    if (categoryMatch && first.x <= 60) {
      flushDesc();
      const code = categoryMatch[1];
      const name = categoryMatch[2];
      const amount = cells[1] ? parseAmount(cells[1].s.split(' ')[0]) : 0;
      if (code.endsWith('000')) {
        primary = { code, name };
        secondary = null;
      } else {
        secondary = { code, name, subtotal: amount, seq: 0 };
        subtotals.push({
          branchName: branch?.name || '',
          code,
          name,
          subtotal: amount
        });
      }
      continue;
    }

    // 明細列：單位 數量 單價 預算數 說明
    if (first.x >= 180 && first.x <= 220 && cells.length >= 4) {
      const [unitCell, qtyCell, priceCell, restCell] = cells;
      const restMatch = restCell.s.match(/^([\d,]+)\s*(.*)$/);
      if (restMatch && /^[\d,]+$/.test(qtyCell.s) && /^[\d,]+$/.test(priceCell.s)) {
        flushDesc();
        const effectivePrimary =
          primary ||
          (secondary ? PRIMARY_BY_DIGIT[secondary.code[0]] : undefined) ||
          PRIMARY_BY_DIGIT['2'];
        if (secondary) secondary.seq += 1;
        const seq = secondary?.seq || candidates.length + 1;
        const branchCode = branch?.code || '';
        current = {
          budgetCode: `${fiscalYear}-${branchCode}-${effectivePrimary.code}-${
            secondary?.code || '0000'
          }-${String(seq).padStart(2, '0')}`,
          fiscalYear,
          branchCode,
          branchName: branch?.name || '',
          primaryCode: effectivePrimary.code,
          primaryName: effectivePrimary.name,
          secondaryCode: secondary?.code || '',
          secondaryName: secondary?.name || '',
          subjectName: '',
          accountType: effectivePrimary.code === '3000' ? '資本門' : '經常門',
          planPrefix,
          unit: unitCell.s,
          quantity: parseAmount(qtyCell.s),
          unitPrice: parseAmount(priceCell.s),
          approvedAmount: parseAmount(restMatch[1]),
          notes: ''
        };
        currentDesc = restMatch[2] || '';
        candidates.push(current);
        continue;
      }
    }

    // 說明續行（右欄）
    if (current && first.x >= 430) {
      currentDesc += text;
      continue;
    }
  }
  flushDesc();

  const warnings: string[] = [];
  for (const st of subtotals) {
    const sum = candidates
      .filter(c => c.secondaryCode === st.code && c.branchName === st.branchName)
      .reduce((acc, c) => acc + c.approvedAmount, 0);
    if (st.subtotal > 0 && sum !== st.subtotal) {
      warnings.push(
        `${st.code} ${st.name}：明細合計 ${sum.toLocaleString()} 元與科目小計 ${st.subtotal.toLocaleString()} 元不符，可能明細跨頁未包含在本 PDF 內，請確認頁面範圍。`
      );
    }
  }
  if (candidates.some(c => !c.branchCode)) {
    warnings.push(
      '部分項目位於分支計畫標題之前（PDF 起始頁在分支計畫中段），匯入時將套用下方指定的分支計畫代碼與名稱。'
    );
  }
  if (candidates.length === 0) {
    warnings.push(
      '未辨識到任何預算明細列，請確認上傳的是「歲出計畫說明提要與各項費用明細表」PDF（需為文字型 PDF，非掃描影像）。'
    );
  }

  return { fiscalYear, planPrefix, candidates, warnings };
}
