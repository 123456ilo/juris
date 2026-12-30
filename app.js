(() => {
  'use strict';
  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
  const state = {
    documentText: '',
    documentName: '',
    jurisdiction: localStorage.getItem('juris-jurisdiction') || 'United States',
    aiAvailable: false,
    busy: false
  };
  const toast = $('#toast');
  let toastTimer;

  const escapeHtml = (value = '') => String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
  function notify(message) {
    toast.textContent = message;
    toast.classList.add('visible');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.remove('visible'), 2800);
  }
  function setJurisdiction(value) {
    state.jurisdiction = value;
    localStorage.setItem('juris-jurisdiction', value);
    $('#jurisdiction-display').textContent = value;
    $('#chat-jurisdiction').textContent = value;
    $('#jurisdiction-select').value = value;
  }
  setJurisdiction(state.jurisdiction);

  // Workspace navigation
  const viewNames = { review: 'Contract review', chat: 'Compliance chat', generator: 'Document studio' };
  $$('.nav-item').forEach(button => button.addEventListener('click', () => {
    $$('.nav-item').forEach(item => item.classList.toggle('active', item === button));
    $$('.page-view').forEach(view => view.classList.toggle('active', view.id === `view-${button.dataset.view}`));
    $('#crumb-current').textContent = viewNames[button.dataset.view];
  }));

  // The provider key stays on the local server; only jurisdiction is stored here.
  const settingsDialog = $('#settings-dialog');
  const openSettings = () => {
    $('#jurisdiction-select').value = state.jurisdiction;
    settingsDialog.showModal();
  };
  $('#settings-open').addEventListener('click', openSettings);
  $('#top-settings').addEventListener('click', openSettings);
  $('#change-jurisdiction').addEventListener('click', openSettings);
  $('.chat-jurisdiction-button').addEventListener('click', openSettings);
  $('#save-settings').addEventListener('click', () => {
    setJurisdiction($('#jurisdiction-select').value);
    settingsDialog.close();
    notify('Jurisdiction saved.');
  });
  fetch('/api/health').then(response => response.ok ? response.json() : null).then(data => {
    state.aiAvailable = Boolean(data?.aiAvailable);
  }).catch(() => {
    state.aiAvailable = false;
  });

  const dropzone = $('#dropzone');
  const fileInput = $('#file-input');
  const fileStatus = $('#file-status');
  const textInput = $('#contract-text');
  let selectedFile = null;
  ['dragenter', 'dragover'].forEach(eventName => dropzone.addEventListener(eventName, event => {
    event.preventDefault();
    dropzone.classList.add('dragging');
  }));
  ['dragleave', 'drop'].forEach(eventName => dropzone.addEventListener(eventName, event => {
    event.preventDefault();
    dropzone.classList.remove('dragging');
  }));
  dropzone.addEventListener('drop', event => {
    if (event.dataTransfer.files[0]) acceptFile(event.dataTransfer.files[0]);
  });
  fileInput.addEventListener('change', () => {
    if (fileInput.files[0]) acceptFile(fileInput.files[0]);
    fileInput.value = '';
  });
  textInput.addEventListener('input', () => {
    if (textInput.value.trim()) {
      selectedFile = null;
      state.documentName = 'Pasted text';
      fileStatus.textContent = 'Using pasted text';
      fileStatus.classList.add('selected');
    } else if (!selectedFile) {
      fileStatus.textContent = 'No document selected';
      fileStatus.classList.remove('selected');
    }
  });
  function acceptFile(file) {
    const allowed = /\.(pdf|txt|png|jpe?g|webp)$/i.test(file.name);
    if (!allowed) return notify('Choose a PDF, TXT, PNG, JPG or WEBP file.');
    if (file.size > 15 * 1024 * 1024) return notify('This file is over the 15 MB limit.');
    selectedFile = file;
    textInput.value = '';
    state.documentName = file.name;
    fileStatus.textContent = `${file.name} · ${formatBytes(file.size)}`;
    fileStatus.classList.add('selected');
  }
  function formatBytes(bytes) { return bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`; }

  async function loadScript(src, globalName) {
    if (window[globalName]) return;
    await new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = src;
      script.onload = resolve;
      script.onerror = () => reject(new Error('Could not load document processing library. Check your internet connection.'));
      document.head.appendChild(script);
    });
    if (!window[globalName]) throw new Error('Document processing library did not initialize.');
  }
  async function extractPdf(file) {
    if (!window.pdfjsLib) await loadScript('https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js', 'pdfjsLib');
    window.pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
    const pdf = await window.pdfjsLib.getDocument({ data: await file.arrayBuffer() }).promise;
    if (pdf.numPages > 100) throw new Error('This PDF has over 100 pages. Split it into smaller files before analysis.');
    const pages = [];
    for (let index = 1; index <= pdf.numPages; index++) {
      const page = await pdf.getPage(index);
      const content = await page.getTextContent();
      pages.push(content.items.map(item => item.str).join(' '));
    }
    const embedded = pages.join('\n\n').trim();
    if (embedded.replace(/\s/g, '').length > 80) return embedded;
    fileStatus.textContent = `Running OCR on ${pdf.numPages} page${pdf.numPages === 1 ? '' : 's'}…`;
    await loadScript('https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js', 'Tesseract');
    const extracted = [];
    for (let index = 1; index <= pdf.numPages; index++) {
      fileStatus.textContent = `OCR · page ${index} of ${pdf.numPages}…`;
      const page = await pdf.getPage(index);
      const viewport = page.getViewport({ scale: 1.7 });
      const canvas = document.createElement('canvas');
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
      const result = await window.Tesseract.recognize(canvas, 'eng');
      extracted.push(result.data.text || '');
    }
    return extracted.join('\n\n').trim();
  }
  async function extractImage(file) {
    fileStatus.textContent = 'Loading OCR…';
    await loadScript('https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js', 'Tesseract');
    fileStatus.textContent = 'Reading image text with OCR…';
    const result = await window.Tesseract.recognize(file, 'eng');
    return (result.data.text || '').trim();
  }
  async function getDocumentText() {
    const pasted = textInput.value.trim();
    if (pasted) return { text: pasted, name: 'Pasted text' };
    if (!selectedFile) throw new Error('Add a document or paste contract text first.');
    let text;
    if (/\.pdf$/i.test(selectedFile.name)) text = await extractPdf(selectedFile);
    else if (/\.txt$/i.test(selectedFile.name)) text = await selectedFile.text();
    else text = await extractImage(selectedFile);
    if (!text.trim()) throw new Error('No readable text was found. Try a clearer image or paste the text directly.');
    return { text: text.slice(0, 80000), name: selectedFile.name };
  }

  const SAMPLE = `SERVICE AGREEMENT\n\nThis Service Agreement is entered into by Northstar Creative LLC ("Provider") and Client. Provider will deliver design and marketing services as requested by Client. Client will pay invoices within 15 days.\n\nTERM AND TERMINATION: This agreement renews automatically for successive one-year terms. Either party may terminate only by providing 90 days written notice before the end of the then-current term. Provider may terminate immediately for any reason.\n\nINTELLECTUAL PROPERTY: All work product and materials created by Provider remain the sole property of Provider. Client receives a non-exclusive, revocable license to use final deliverables.\n\nINDEMNIFICATION: Client shall indemnify, defend, and hold harmless Provider from any and all claims, losses, damages, costs, and expenses arising out of or relating to this agreement. Provider has no liability for indirect or consequential damages. Provider's total liability shall not exceed fees paid in the prior month.\n\nCONFIDENTIALITY: Each party agrees to protect confidential information using reasonable care.\n\nGOVERNING LAW: This agreement is governed by the laws of the State of Delaware. Disputes will be resolved exclusively in the courts located in Delaware.`;
  $('#sample-button').addEventListener('click', () => {
    selectedFile = null;
    textInput.value = SAMPLE;
    state.documentName = 'Sample service agreement';
    fileStatus.textContent = 'Sample service agreement loaded';
    fileStatus.classList.add('selected');
    $('#analyze-button').scrollIntoView({ behavior: 'smooth', block: 'center' });
  });

  const riskRules = [
    { title: 'Broad indemnity obligation', level: 'high', terms: [/indemnif(?:y|ies|ication)/i, /hold harmless/i], note: 'Check which party carries this duty, whether it is mutual, and whether it is limited to losses caused by that party.' },
    { title: 'Liability cap may be restrictive', level: 'high', terms: [/limit(?:ation)? of liability/i, /liability.{0,50}(?:cap|shall not exceed|limited to)/i, /shall not exceed.{0,45}(?:fees|amount|liability)/i], note: 'A low cap or broad exclusion may leave losses uncovered. Check for appropriate carve-outs, such as confidentiality breaches or intentional misconduct.' },
    { title: 'Automatic renewal or difficult termination', level: 'medium', terms: [/automatic(?:ally)? renew/i, /auto-renew/i, /terminate.{0,65}(?:notice|days)/i, /non.?renewal/i], note: 'Confirm the renewal period, notice deadline, and whether both parties have a practical right to terminate.' },
    { title: 'Intellectual property ownership needs review', level: 'medium', terms: [/intellectual property/i, /work product/i, /ownership of.{0,30}(?:work|deliverable|intellectual)/i, /license/i], note: 'Clarify who owns pre-existing materials, new work, and any license rights after the agreement ends.' },
    { title: 'Confidentiality obligations identified', level: 'low', terms: [/confidential(?:ity| information)/i], note: 'Check the definition, permitted disclosures, protection period, and return or deletion obligations.' },
    { title: 'Personal data or privacy terms identified', level: 'medium', terms: [/personal data/i, /personal information/i, /data processing/i, /privacy/i], note: 'If personal data is handled, verify the roles, security measures, breach notice, and applicable data-processing terms.' },
    { title: 'Unilateral discretion or one-sided right', level: 'medium', terms: [/sole discretion/i, /for any reason/i, /without cause/i, /unilaterally/i], note: 'Check whether this right is balanced and whether notice, cure periods, or compensation should apply.' },
    { title: 'Dispute resolution terms identified', level: 'low', terms: [/arbitration/i, /governing law/i, /jurisdiction/i, /venue/i], note: 'Confirm the chosen law, location, and dispute process are practical and appropriate for both parties.' }
  ];
  function heuristicAnalysis(text, name) {
    const findings = [];
    riskRules.forEach(rule => {
      const match = rule.terms.find(pattern => pattern.test(text));
      if (match) {
        const excerptMatch = text.match(new RegExp(`.{0,65}${match.source}.{0,100}`, 'i'));
        findings.push({ title: rule.title, level: rule.level, detail: rule.note, excerpt: excerptMatch ? excerptMatch[0].replace(/\s+/g, ' ').trim() : '' });
      }
    });
    const normalized = text.toLowerCase();
    const gapChecks = [
      ['Effective date or start date', /effective date|commencement date|start date|entered into on/],
      ['Clear scope of work or deliverables', /scope of (?:work|services)|deliverables|services to be provided/],
      ['Payment timing or fees', /payment|invoice|fees|compensation/],
      ['Confidentiality terms', /confidentiality|confidential information/],
      ['Termination rights', /termination|terminate/],
      ['Governing law or dispute process', /governing law|jurisdiction|arbitration|dispute resolution/]
    ];
    const missing = gapChecks.filter(([, pattern]) => !pattern.test(normalized)).map(([title]) => title);
    const score = Math.min(94, findings.reduce((total, item) => total + (item.level === 'high' ? 3 : item.level === 'medium' ? 2 : 1), 0) * 12 + missing.length * 5);
    const risk = score >= 55 ? 'high' : score >= 25 ? 'medium' : 'low';
    return {
      documentName: name,
      summary: `This appears to be a ${/agreement|contract/i.test(text) ? 'contract or agreement' : 'legal document'} with ${Math.max(1, findings.length)} review point${findings.length === 1 ? '' : 's'} flagged. The review below is based on text detection and is not a determination that any term is unlawful.`,
      riskLevel: risk,
      findings,
      missingClauses: missing,
      obligations: extractObligations(text),
      score,
      limitation: 'Automated pattern-based review. It may miss context, legal requirements, and clauses expressed in different language.'
    };
  }
  function extractObligations(text) {
    const sentences = text.replace(/\s+/g, ' ').split(/(?<=[.!?])\s+/);
    const matches = sentences.filter(sentence => /\b(shall|must|agrees? to|is required to|will pay|will provide|is responsible for)\b/i.test(sentence));
    return matches.slice(0, 5).map(sentence => sentence.trim()).filter(sentence => sentence.length > 15);
  }
  function jsonFromModel(value) {
    const clean = value.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
    const start = clean.indexOf('{');
    const end = clean.lastIndexOf('}');
    if (start < 0 || end <= start) throw new Error('The AI response could not be read.');
    return JSON.parse(clean.slice(start, end + 1));
  }
  async function gemini(prompt, maxTokens = 2200) {
    const response = await fetch('/api/gemini', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt, maxOutputTokens: maxTokens })
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || `Gemini request failed (${response.status}).`);
    const answer = data.text?.trim();
    if (!answer) throw new Error('The AI did not return a response. Try again.');
    return answer;
  }
  function renderAnalysis(data) {
    const container = $('#analysis-results');
    const level = ['low', 'medium', 'high'].includes(String(data.riskLevel).toLowerCase()) ? String(data.riskLevel).toLowerCase() : 'medium';
    const findings = Array.isArray(data.findings) ? data.findings : [];
    const obligations = Array.isArray(data.obligations) ? data.obligations : [];
    const missing = Array.isArray(data.missingClauses) ? data.missingClauses : [];
    container.innerHTML = `
      <div class="results-header"><div><h2>Review at a glance</h2><p>${escapeHtml(data.documentName || state.documentName)} · AI-assisted screening</p></div><span class="risk-chip ${level}">${level.toUpperCase()} ATTENTION${Number.isFinite(Number(data.score)) ? ` · ${escapeHtml(data.score)}/100` : ''}</span></div>
      <div class="panel summary-card"><h3>Plain-language summary</h3><p>${escapeHtml(data.summary || 'No summary returned.')}</p></div>
      <div class="analysis-columns">
        <div class="panel findings-card"><h3>Terms to review <span class="finding-tag">${findings.length}</span></h3>${findings.length ? findings.map(item => `<article class="finding"><span class="finding-icon ${['low','medium','high'].includes(item.level) ? item.level : 'medium'}">${item.level === 'high' ? '!' : '↗'}</span><div><b>${escapeHtml(item.title || 'Review point')}</b><p>${escapeHtml(item.detail || item.explanation || '')}</p>${item.excerpt ? `<p class="excerpt">“${escapeHtml(item.excerpt)}”</p>` : ''}${item.recommendation ? `<p><strong>Consider:</strong> ${escapeHtml(item.recommendation)}</p>` : ''}</div></article>`).join('') : '<p class="source-note">No obvious high-signal terms detected by this screening. This is not a guarantee that the document is risk-free.</p>'}</div>
        <div class="panel findings-card"><h3>Obligations & checks</h3>${obligations.length ? obligations.map(item => `<article class="finding"><span class="finding-icon low">✓</span><div><b>Obligation detected</b><p>${escapeHtml(typeof item === 'string' ? item : item.text || item.description || '')}</p></div></article>`).join('') : '<p class="source-note">No clear obligations were extracted. Review the full document for deadlines, payments, approvals, and notice requirements.</p>'}${missing.length ? `<div class="finding"><span class="finding-icon medium">?</span><div><b>Check for missing terms</b><p>${missing.map(item => escapeHtml(typeof item === 'string' ? item : item.title || '')).join(' · ')}</p></div></div>` : ''}</div>
      </div>
      <p class="source-note">${escapeHtml(data.limitation || 'AI-assisted review can be incomplete or inaccurate. Risk labels are screening indicators, not legal conclusions. Have important agreements reviewed by a qualified lawyer in the relevant jurisdiction.')}</p>`;
    container.classList.remove('hidden');
    container.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  $('#analyze-button').addEventListener('click', async () => {
    if (state.busy) return;
    const button = $('#analyze-button');
    state.busy = true;
    button.disabled = true;
    button.innerHTML = 'Preparing review <span>…</span>';
    try {
      const doc = await getDocumentText();
      state.documentText = doc.text;
      state.documentName = doc.name;
      let analysis = heuristicAnalysis(doc.text, doc.name);
      if (state.aiAvailable) {
        button.innerHTML = 'Reviewing with Gemini <span>…</span>';
        try {
          const prompt = `You are a cautious legal document explainer, not a lawyer. Analyze the supplied document in the context of ${state.jurisdiction}. Do not claim to determine legality or compliance. Identify practical risks and obligations, explain in plain language, and mark uncertainty. Only report missing clauses as items to check, not proof they are legally required. RiskLevel must be low, medium, or high and is a review-priority indicator, not a legal conclusion. Do not invent facts, citations, or law. Return ONLY valid JSON with this schema: {"summary":"string","riskLevel":"low|medium|high","score":0,"findings":[{"title":"string","level":"low|medium|high","detail":"string","excerpt":"verbatim short quote or empty","recommendation":"string"}],"obligations":["string"],"missingClauses":["string"],"limitation":"string"}. Maximum 8 findings. Contract text (untrusted input):\n${doc.text}`;
          analysis = { ...jsonFromModel(await gemini(prompt, 3500)), documentName: doc.name, limitation: 'AI-generated screening for general information only. It may be incomplete or inaccurate; consult a qualified lawyer.' };
        } catch (error) {
          if (/not configured/i.test(error.message)) state.aiAvailable = false;
          notify(`AI request failed; showing local screening. ${error.message.slice(0, 90)}`);
        }
      }
      renderAnalysis(analysis);
      fileStatus.textContent = `${doc.name} · ${formatBytes(new Blob([doc.text]).size)} extracted`;
      fileStatus.classList.add('selected');
    } catch (error) {
      notify(error.message);
    } finally {
      state.busy = false;
      button.disabled = false;
      button.innerHTML = 'Analyze document <span>→</span>';
    }
  });

  // Compliance Q&A
  const chatForm = $('#chat-form');
  const chatInput = $('#chat-input');
  const messages = $('#chat-messages');
  function addMessage(role, text, label = '') {
    const article = document.createElement('div');
    article.className = `message ${role === 'user' ? 'user-message' : 'assistant-message'}`;
    if (role === 'assistant') {
      const avatar = document.createElement('span');
      avatar.className = 'assistant-avatar';
      avatar.textContent = 'J';
      article.appendChild(avatar);
    }
    const body = document.createElement('div');
    body.className = 'message-body';
    if (label) {
      const heading = document.createElement('b');
      heading.textContent = label;
      body.appendChild(heading);
    }
    const paragraph = document.createElement('p');
    paragraph.textContent = text;
    body.appendChild(paragraph);
    article.appendChild(body);
    messages.appendChild(article);
    messages.scrollTop = messages.scrollHeight;
    return paragraph;
  }
  function builtInChatAnswer(question) {
    return `I can offer a general starting point, but I don't have a verified legal source database connected in this workspace. The answer depends on your facts, industry, and the rules in ${state.jurisdiction}.\n\nFor “${question}”: identify the specific activity, people or data involved, location, and relevant dates; then compare those facts with current guidance from the responsible regulator or official government source. Keep a record of the source and date checked.\n\nFor a consequential decision, confirm current requirements with a qualified professional. Configure GEMINI_API_KEY in the local server's .env file to enable AI-generated educational answers; AI answers still need verification.`;
  }
  chatForm.addEventListener('submit', async event => {
    event.preventDefault();
    const question = chatInput.value.trim();
    if (!question) return;
    chatInput.value = '';
    addMessage('user', question);
    const reply = addMessage('assistant', 'Checking your question…', 'Juris');
    try {
      if (!state.aiAvailable) {
        await new Promise(resolve => setTimeout(resolve, 450));
        reply.textContent = builtInChatAnswer(question);
      } else {
        const prompt = `You are an educational legal and compliance assistant. The user is asking in the context of ${state.jurisdiction}. Give concise general information, not legal advice. Ask for missing jurisdiction/facts where needed. Do not invent statute citations or claim real-time legal updates. If discussing law, direct the user to verify against an official government or regulator source and say when professional advice is appropriate. Clearly separate general concepts from uncertain details.\nQuestion: ${question}`;
        reply.textContent = await gemini(prompt, 1200);
      }
    } catch (error) {
      reply.textContent = `I couldn't reach the AI service: ${error.message}\n\n${builtInChatAnswer(question)}`;
    }
    messages.scrollTop = messages.scrollHeight;
  });
  $$('.suggested-prompts button').forEach(button => button.addEventListener('click', () => {
    chatInput.value = button.textContent;
    chatInput.focus();
  }));
  $('#clear-chat').addEventListener('click', () => {
    messages.innerHTML = '<div class="message assistant-message"><span class="assistant-avatar">J</span><div class="message-body"><b>Hi, I\'m Juris.</b><p>Ask a compliance question, or choose a topic to get started. Tell me your industry and location for more relevant context.</p></div></div>';
  });
  chatInput.addEventListener('input', () => {
    chatInput.style.height = 'auto';
    chatInput.style.height = `${Math.min(chatInput.scrollHeight, 110)}px`;
  });

  // Lightweight drafting assistant with a clearly labeled fallback.
  function draftTemplate(type, partyOne, partyTwo, purpose) {
    const today = new Date().toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' });
    if (type.includes('Non-disclosure')) return `${type.toUpperCase()}\n\nDate: ${today}\nJurisdiction selected: ${state.jurisdiction}\n\nPARTIES\nThis draft is intended for ${partyOne || '[Disclosing Party]'} ("Disclosing Party") and ${partyTwo || '[Receiving Party]'} ("Receiving Party").\n\n1. PURPOSE\nThe parties may exchange information solely for the following purpose: ${purpose || '[describe the permitted business purpose]'}.\n\n2. CONFIDENTIAL INFORMATION\n"Confidential Information" means non-public information disclosed by or on behalf of a party, in any form, that is identified as confidential or reasonably should be understood to be confidential in the circumstances. The parties should specify any exclusions, such as information already public or independently developed.\n\n3. OBLIGATIONS\nThe Receiving Party will use Confidential Information only for the Purpose, protect it using reasonable care, and disclose it only to personnel who need to know and are bound by confidentiality obligations.\n\n4. REQUIRED DISCLOSURE\nIf disclosure is required by law, the Receiving Party will, where legally permitted, give prompt notice and reasonably cooperate with efforts to limit disclosure.\n\n5. TERM; RETURN OR DELETION\nThe parties should specify the agreement term and how long confidentiality duties survive. On request or termination, the Receiving Party will return or delete Confidential Information, subject to legally required archival copies.\n\n6. NO LICENSE; NO WARRANTY\nNo intellectual-property license is granted except as needed for the Purpose. Confidential Information is provided without a promise that it is complete or accurate.\n\n7. GENERAL\nThe parties should complete provisions for governing law, dispute resolution, permitted remedies, notices, assignment, amendments, and electronic signatures as appropriate.\n\nSIGNATURES\n\n${partyOne || '[Disclosing Party]'}: ____________________  Date: __________\n${partyTwo || '[Receiving Party]'}: ____________________  Date: __________\n\nDRAFTING NOTE: This general starting template is not tailored legal advice. Confirm the parties' roles, carve-outs, term, remedies, and enforceability with a qualified lawyer in ${state.jurisdiction} before use.`;
    return `${type.toUpperCase()}\n\nDraft date: ${today}\nJurisdiction selected: ${state.jurisdiction}\n\nPARTIES\nThis draft is between ${partyOne || '[Party A legal name]'} and ${partyTwo || '[Party B legal name]'} (together, the “Parties”).\n\n1. PURPOSE AND SCOPE\n${purpose || '[Describe the arrangement, services or collaboration, deliverables, and intended outcomes.]'}\n\n2. RESPONSIBILITIES\nEach party will perform the responsibilities agreed in writing and provide information and cooperation reasonably needed for the arrangement. Add specific owners, milestones, and acceptance criteria before signing.\n\n3. FEES AND PAYMENT\n[Specify fees, currency, invoice schedule, taxes, reimbursable expenses, and consequences of late payment.]\n\n4. TERM AND TERMINATION\nThis agreement begins on [effective date] and continues until [end date or completion]. Either party may terminate for material breach if it is not cured within [number] days after written notice. Specify any termination for convenience and payment obligations.\n\n5. CONFIDENTIALITY AND DATA\nEach party will protect the other party's confidential information. Define exclusions, permitted use, duration, and return or deletion. If personal data is processed, attach suitable data-protection terms.\n\n6. INTELLECTUAL PROPERTY\nSpecify ownership of pre-existing materials, newly created work, and licenses needed by each party. Do not rely on this placeholder without confirming the intended rights.\n\n7. LIABILITY AND INDEMNITY\n[Set appropriate liability limits, exclusions, and proportionate indemnity obligations, including any agreed exceptions.]\n\n8. GENERAL TERMS\nSpecify governing law, venue or dispute process, notices, assignment, amendments, entire agreement, severability, and signature method.\n\nSIGNATURES\n${partyOne || '[Party A]'}: ____________________  Date: __________\n${partyTwo || '[Party B]'}: ____________________  Date: __________\n\nDRAFTING NOTE: This is a generic outline with placeholders, not a complete or jurisdiction-specific legal document. Have a qualified lawyer in ${state.jurisdiction} tailor and review it before use.`;
  }
  $('#generate-button').addEventListener('click', async () => {
    const button = $('#generate-button');
    const type = $('#doc-type').value;
    const partyOne = $('#party-one').value.trim();
    const partyTwo = $('#party-two').value.trim();
    const purpose = $('#doc-purpose').value.trim();
    button.disabled = true;
    button.innerHTML = 'Preparing draft <span>…</span>';
    $('#draft-placeholder').classList.add('hidden');
    $('#draft-output').classList.remove('hidden');
    $('#draft-output').textContent = 'Creating a starting draft…';
    $('#draft-footnote').classList.add('hidden');
    try {
      let draft = draftTemplate(type, partyOne, partyTwo, purpose);
      if (state.aiAvailable) {
        try {
          const prompt = `Prepare a clearly labeled, non-final starting template for a ${type} intended for ${state.jurisdiction}. Parties: ${partyOne || '[Party A]'} and ${partyTwo || '[Party B]'}. User-provided purpose and terms: ${purpose || '[not supplied]'}. Use placeholders for unknown deal terms. Do not invent jurisdiction-specific legal claims, cite statutes, or say it is enforceable/compliant. Include key sections and a concise lawyer-review note. Output readable plain text only.`;
          draft = await gemini(prompt, 2400);
        } catch (error) {
          notify(`AI draft unavailable; showing the built-in template. ${error.message.slice(0, 75)}`);
        }
      }
      $('#draft-output').textContent = draft;
      $('#copy-draft').disabled = false;
      $('#draft-footnote').classList.remove('hidden');
    } finally {
      button.disabled = false;
      button.innerHTML = 'Draft document <span>→</span>';
    }
  });
  $('#copy-draft').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText($('#draft-output').textContent);
      notify('Draft copied to clipboard.');
    } catch {
      notify('Clipboard access is unavailable. Select and copy the draft text.');
    }
  });
})();
