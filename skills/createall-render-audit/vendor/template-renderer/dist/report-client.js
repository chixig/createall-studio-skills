/** Serialized into the offline workbench. Only the selected sample has active images. */
export function mountReview(prepare, qa, data) {
    const get = (id) => {
        const node = document.getElementById(id);
        if (!node)
            throw new Error('Missing review control: ' + id);
        return node;
    };
    const all = (selector, root = document) => Array.from(root.querySelectorAll(selector));
    const press = (el, value) => el.setAttribute('aria-pressed', String(value));
    const on = (id, action) => get(id).addEventListener('click', action);
    const left = get('originalScroll'), right = get('liveScroll'), stage = get('liveStage');
    const originalFrame = get('originalFrame'), liveFrame = get('liveFrame'), original = get('original');
    const samplePicker = document.querySelector('#sample');
    const layerPicker = get('layerPicker'), copy = get('copy');
    const file = get('file'), note = get('note');
    const tester = get('tester');
    const presets = all('#presets button'), widths = all('#widths button');
    const issues = new Map(), answers = new Map(), trials = new Map();
    const types = { TEXT: '活字', IMAGE_SLOT: '独立图槽', DECORATION: '装饰层', STATIC_PROTECTED: '保护屏' };
    const sources = { CLIPPING_STACK: '剪切蒙版图槽', SMART_OBJECT: '智能对象' };
    const originalNodes = new WeakMap();
    const imageSources = new WeakMap();
    let sampleIndex = 0, sample, run, selected;
    let slots = [], fit = true, scale = 1, activeIssueKey = '', noteDirty = false;
    const viewKey = () => sampleIndex + '/' + (run?.width ?? 0);
    const nodeKey = (el) => viewKey() + '/' + slots.indexOf(el);
    const issueKey = (issue) => [issue.sampleIndex, issue.width, issue.nodeIndex, issue.presetLabel].join('/');
    const imageSrc = (path) => data.embeddedImages?.[path] ?? path;
    const reportSig = data.samples.map(s => s.slug + '@' + s.width + 'x' + s.height + ':' + s.renders.map(r => r.width).join(',')).join('|');
    function hashSignature(text) {
        let h = 2166136261;
        for (let i = 0; i < text.length; i++) {
            h ^= text.charCodeAt(i);
            h = Math.imul(h, 16777619);
        }
        return (h >>> 0).toString(36);
    }
    const storageKey = 'createall-render-draft:v1:' + data.samples.length + ':' + hashSignature(reportSig);
    function readStore() {
        for (const kind of ['localStorage', 'sessionStorage']) {
            try {
                const value = window[kind].getItem(storageKey);
                if (value !== null)
                    return value;
            }
            catch { /* Storage can be disabled in restricted contexts. */ }
        }
        return null;
    }
    function writeStore(raw) {
        for (const kind of ['localStorage', 'sessionStorage']) {
            try {
                if (raw === null)
                    window[kind].removeItem(storageKey);
                else
                    window[kind].setItem(storageKey, raw);
                return;
            }
            catch { /* Fall through to sessionStorage when localStorage is unavailable. */ }
        }
    }
    function countAnswers() {
        let total = 0;
        for (const list of answers.values())
            for (const value of list)
                if (value)
                    total++;
        return total;
    }
    function hasProblemAnswer() {
        for (const list of answers.values())
            for (const value of list)
                if (value === '有问题')
                    return true;
        return false;
    }
    function hasAnyDraft() {
        return issues.size > 0 || countAnswers() > 0 || Boolean(tester.value.trim());
    }
    function updateClearButton() {
        get('clearDraft').hidden = !hasAnyDraft();
    }
    function persistDraft() {
        const active = hasAnyDraft();
        if (!active) {
            writeStore(null);
            updateClearButton();
            return;
        }
        writeStore(JSON.stringify({
            v: 1,
            sig: reportSig,
            tester: tester.value,
            answers: [...answers.entries()],
            issues: [...issues.entries()],
        }));
        updateClearButton();
    }
    function isRecord(value) {
        return typeof value === 'object' && value !== null && !Array.isArray(value);
    }
    function isFiniteNum(value) {
        return typeof value === 'number' && Number.isFinite(value);
    }
    function restoreDraft() {
        const raw = readStore();
        if (!raw)
            return;
        let parsed;
        try {
            parsed = JSON.parse(raw);
        }
        catch {
            return;
        }
        if (!isRecord(parsed) || parsed.v !== 1 || parsed.sig !== reportSig)
            return;
        if (typeof parsed.tester === 'string')
            tester.value = parsed.tester;
        if (Array.isArray(parsed.answers)) {
            for (const entry of parsed.answers) {
                if (!Array.isArray(entry) || entry.length !== 2)
                    continue;
                const [key, list] = entry;
                if (typeof key !== 'string' || !Array.isArray(list))
                    continue;
                const match = /^(\d+)\/(\d+)$/.exec(key);
                if (!match)
                    continue;
                const idx = Number(match[1]), w = Number(match[2]);
                const target = data.samples[idx];
                if (!target || !target.renders.some(r => r.width === w))
                    continue;
                answers.set(key, list.slice(0, data.questions.length).map(v => (v === '通过' || v === '有问题' ? v : '')));
            }
        }
        if (Array.isArray(parsed.issues)) {
            for (const entry of parsed.issues) {
                if (!Array.isArray(entry) || entry.length !== 2)
                    continue;
                const [, rawIssue] = entry;
                if (!isRecord(rawIssue))
                    continue;
                const sIdx = rawIssue.sampleIndex;
                const sSlug = rawIssue.sampleSlug;
                const w = rawIssue.width;
                const scr = rawIssue.screenIndex;
                const nIdx = rawIssue.nodeIndex;
                const label = rawIssue.presetLabel;
                const bbox = rawIssue.bbox;
                if (!isFiniteNum(sIdx) || !Number.isInteger(sIdx) || sIdx < 0 || sIdx >= data.samples.length)
                    continue;
                const target = data.samples[sIdx];
                if (!target || typeof sSlug !== 'string' || target.slug !== sSlug)
                    continue;
                if (!isFiniteNum(w) || !target.renders.some(r => r.width === w))
                    continue;
                if (!isFiniteNum(scr) || !isFiniteNum(nIdx) || !Number.isInteger(nIdx) || nIdx < 0)
                    continue;
                if (typeof label !== 'string' || !label)
                    continue;
                if (!isRecord(bbox) || !isFiniteNum(bbox.left) || !isFiniteNum(bbox.top) ||
                    !isFiniteNum(bbox.right) || !isFiniteNum(bbox.bottom) ||
                    !isFiniteNum(bbox.width) || !isFiniteNum(bbox.height))
                    continue;
                const restored = {
                    sampleIndex: sIdx,
                    sampleSlug: sSlug,
                    width: w,
                    screenIndex: scr,
                    slotKind: typeof rawIssue.slotKind === 'string' ? rawIssue.slotKind : '',
                    layerId: typeof rawIssue.layerId === 'string' ? rawIssue.layerId : '',
                    layerPath: typeof rawIssue.layerPath === 'string' ? rawIssue.layerPath : '',
                    bbox: { left: bbox.left, top: bbox.top, right: bbox.right, bottom: bbox.bottom, width: bbox.width, height: bbox.height },
                    renderMode: typeof rawIssue.renderMode === 'string' ? rawIssue.renderMode : '',
                    presetLabel: label,
                    note: typeof rawIssue.note === 'string' ? rawIssue.note : '',
                    nodeIndex: nIdx,
                };
                issues.set(issueKey(restored), restored);
            }
        }
        if (hasAnyDraft()) {
            const answered = countAnswers();
            get('exportFeedback').textContent = '已自动恢复上次记录（共 ' + issues.size + ' 条问题' +
                (answered ? '，' + answered + ' 项已打卡' : '') + '）';
        }
    }
    function row(parent, key, value) {
        const dt = document.createElement('dt'), dd = document.createElement('dd');
        dt.textContent = key;
        dd.textContent = String(value);
        parent.append(dt, dd);
    }
    function tab(ticket) {
        get('slots').hidden = ticket;
        get('ticket').hidden = !ticket;
        get('slotsTab').setAttribute('aria-selected', String(!ticket));
        get('ticketTab').setAttribute('aria-selected', String(ticket));
    }
    on('slotsTab', () => tab(false));
    on('ticketTab', () => tab(true));
    // Keep browser layout in source CSS pixels. Scaling belongs only to the two viewports.
    function layout() {
        const width = run?.width ?? sample.width;
        const available = Math.max(1, Math.min(left.clientWidth, right.clientWidth) - 24);
        scale = fit ? Math.min(1, available / width) : 1;
        const displayWidth = width * scale;
        originalFrame.style.width = liveFrame.style.width = displayWidth + 'px';
        originalFrame.style.height = (sample.height * displayWidth / sample.width) + 'px';
        if (!run)
            return;
        stage.style.transform = 'none';
        const measured = prepare(qa, stage);
        liveFrame.style.height = Math.ceil(measured.totalHeight * scale) + 'px';
        stage.style.transform = 'scale(' + scale + ')';
        const lines = get('lines');
        lines.replaceChildren();
        for (const end of run.cuts.slice(0, -1)) {
            const line = document.createElement('i');
            line.className = 'cut-line';
            line.style.top = Math.round(end * scale) + 'px';
            lines.append(line);
        }
    }
    function zoom(toFit) {
        const anchor = right.scrollTop / scale;
        fit = toFit;
        press(get('fit'), fit);
        press(get('actual'), !fit);
        layout();
        left.scrollTop = right.scrollTop = anchor * scale;
    }
    on('fit', () => zoom(true));
    on('actual', () => zoom(false));
    window.addEventListener('resize', () => zoom(fit));
    // A shorter original must not pull the edited page back when its last screen expands.
    const synced = new WeakMap();
    for (const [a, b] of [[left, right], [right, left]]) {
        a.addEventListener('scroll', () => {
            if (!run)
                return;
            const last = synced.get(a);
            synced.delete(a);
            if (last && last.x === a.scrollLeft && last.y === a.scrollTop)
                return;
            const aMax = Math.max(0, a.scrollHeight - a.clientHeight);
            const bMax = Math.max(0, b.scrollHeight - b.clientHeight);
            const ratio = aMax > 0 ? a.scrollTop / aMax : 0;
            b.scrollTop = aMax === bMax ? a.scrollTop : Math.round(ratio * bMax);
            b.scrollLeft = a.scrollLeft;
            synced.set(b, { x: b.scrollLeft, y: b.scrollTop });
        });
    }
    for (const button of all('#toggles button')) {
        button.onclick = () => press(button, liveFrame.classList.toggle('show-' + button.dataset.toggle));
    }
    function applyTrial(el, trial) {
        el.classList.toggle('is-off', Boolean(trial.hidden));
        if (el.dataset.slotKind === 'TEXT') {
            const initial = originalNodes.get(el);
            if (trial.copy !== undefined) {
                const firstSpan = initial?.find((n) => n instanceof HTMLElement && n.tagName === 'SPAN');
                delete el.dataset.unmodifiedPsd;
                el.dataset.edited = 'true';
                el.style.whiteSpace = 'pre-wrap';
                el.style.overflowWrap = 'anywhere';
                const stretch = Number(el.dataset.stretchX || '1');
                el.style.transform = stretch !== 1 ? 'scaleX(' + stretch + ')' : '';
                if (firstSpan) {
                    const span = document.createElement('span');
                    for (const prop of ['fontFamily', 'fontSize', 'fontWeight', 'color', 'letterSpacing', 'fontStyle', 'textTransform', 'fontVariantCaps', 'lineHeight']) {
                        if (firstSpan.style[prop])
                            span.style[prop] = firstSpan.style[prop];
                    }
                    span.textContent = trial.copy;
                    el.replaceChildren(span);
                }
                else {
                    el.textContent = trial.copy;
                }
            }
            else if (initial) {
                delete el.dataset.edited;
                el.dataset.unmodifiedPsd = 'true';
                if (el.dataset.pointText === 'true') {
                    el.style.whiteSpace = 'pre';
                    el.style.overflowWrap = 'normal';
                }
                el.replaceChildren(...initial);
            }
        }
        const img = el.querySelector('img');
        if (img && el.dataset.slotKind === 'IMAGE_SLOT') {
            const url = trial.image ?? imageSources.get(img);
            if (url && url !== img.getAttribute('src'))
                img.src = url;
            img.style.objectFit = trial.image ? 'cover' : 'fill';
            el.classList.toggle('is-placeholder', Boolean(trial.placeholder));
            el.dataset.dimension = el.dataset.pixelWidth + ' × ' + el.dataset.pixelHeight;
        }
    }
    function labels(trial) {
        const verb = trial.hidden ? '显示' : '隐藏';
        get('hideText').textContent = verb + '活字';
        get('hideImage').textContent = verb + '原图';
        get('hideDecoration').textContent = verb + '装饰';
        press(get('placeholder'), Boolean(trial.placeholder));
    }
    function change(patch) {
        if (!selected)
            return;
        const key = nodeKey(selected), current = trials.get(key);
        if (current?.image && 'image' in patch && patch.image !== current.image)
            URL.revokeObjectURL(current.image);
        const trial = { ...current, ...patch };
        trials.set(key, trial);
        applyTrial(selected, trial);
        labels(trial);
        if (selected.dataset.slotKind === 'TEXT')
            layout();
    }
    for (const button of ['hideText', 'hideImage', 'hideDecoration'])
        on(button, () => {
            if (selected)
                change({ hidden: !trials.get(nodeKey(selected))?.hidden });
        });
    copy.oninput = () => change({ copy: copy.value });
    on('restoreText', () => {
        change({ copy: undefined, hidden: false });
        copy.value = selected?.textContent ?? '';
    });
    on('tryImage', () => { file.value = ''; file.click(); });
    file.onchange = async () => {
        const image = file.files?.[0], el = selected;
        if (!image || el?.dataset.slotKind !== 'IMAGE_SLOT')
            return;
        const url = URL.createObjectURL(image), probe = new Image();
        probe.src = url;
        try {
            await probe.decode();
        }
        catch {
            URL.revokeObjectURL(url);
            get('fileError').textContent = '图片无法读取，请重新选择。';
            get('fileError').hidden = false;
            return;
        }
        if (selected !== el) {
            URL.revokeObjectURL(url);
            return;
        }
        get('fileError').hidden = true;
        change({ image: url, placeholder: false, hidden: false });
    };
    on('placeholder', () => {
        if (selected)
            change({ placeholder: !trials.get(nodeKey(selected))?.placeholder, hidden: false });
    });
    on('restoreImage', () => {
        get('fileError').hidden = true;
        change({ image: undefined, hidden: false, placeholder: false });
    });
    function layerIssues(el) {
        const idx = slots.indexOf(el);
        if (!run || idx < 0)
            return [];
        const list = [];
        for (const issue of issues.values()) {
            if (issue.sampleIndex === sampleIndex && issue.width === run.width && issue.nodeIndex === idx)
                list.push(issue);
        }
        return list;
    }
    function buildIssue(el, label, issueNote) {
        const d = el.dataset, x = el.offsetLeft, y = el.classList.contains('screen') ? 0 : el.offsetTop;
        const w = el.offsetWidth, h = el.offsetHeight;
        return { sampleIndex, sampleSlug: sample.slug, width: run?.width ?? 0, screenIndex: Number(d.screenIndex),
            slotKind: d.slotKind ?? '', layerId: d.layerId ?? '', layerPath: d.layerPath ?? '',
            bbox: { left: x, top: y, right: x + w, bottom: y + h, width: w, height: h },
            renderMode: el.closest('.screen')?.dataset.renderMode ?? '',
            presetLabel: label, note: issueNote, nodeIndex: slots.indexOf(el) };
    }
    function syncMarkUi(message) {
        const current = selected ? layerIssues(selected) : [];
        const activeLabels = new Set(current.map(item => item.presetLabel));
        for (const b of presets)
            press(b, activeLabels.has(b.textContent ?? ''));
        if (activeIssueKey && (!issues.has(activeIssueKey) || !current.some(item => issueKey(item) === activeIssueKey))) {
            const last = current.at(-1);
            activeIssueKey = last ? issueKey(last) : '';
        }
        const cancel = get('cancel');
        cancel.hidden = current.length === 0;
        cancel.textContent = current.length > 1 ? '清空本层标记 (' + current.length + ')' : '取消本层标记';
        if (message !== undefined)
            get('feedback').textContent = message;
    }
    function flushPendingNote() {
        if (!selected || !run)
            return;
        const trimmed = note.value.trim();
        if (activeIssueKey && issues.has(activeIssueKey)) {
            const existing = issues.get(activeIssueKey);
            if (existing && existing.note !== trimmed) {
                existing.note = trimmed;
                refreshIssues();
                persistDraft();
            }
            noteDirty = false;
            return;
        }
        if (trimmed && noteDirty && layerIssues(selected).length === 0) {
            const fallbackLabel = '其他问题';
            const issue = buildIssue(selected, fallbackLabel, trimmed);
            activeIssueKey = issueKey(issue);
            issues.set(activeIssueKey, issue);
            noteDirty = false;
            refreshIssues();
            persistDraft();
        }
    }
    for (const b of presets)
        b.onclick = () => {
            if (!selected || !run)
                return;
            const label = b.textContent ?? '';
            const key = nodeKey(selected) + '/' + label;
            if (issues.has(key)) {
                issues.delete(key);
                if (activeIssueKey === key) {
                    const last = layerIssues(selected).at(-1);
                    activeIssueKey = last ? issueKey(last) : '';
                    note.value = last?.note ?? '';
                }
                noteDirty = false;
                refreshIssues();
                persistDraft();
                syncMarkUi('已取消标记「' + label + '」' + (issues.size ? '（剩余 ' + issues.size + ' 条）' : ''));
            }
            else {
                const issue = buildIssue(selected, label, note.value.trim());
                issues.set(key, issue);
                activeIssueKey = key;
                noteDirty = false;
                refreshIssues();
                persistDraft();
                syncMarkUi('已自动记录「' + label + '」（共 ' + issues.size + ' 条）');
            }
        };
    note.oninput = () => {
        if (!selected || !run)
            return;
        const trimmed = note.value.trim();
        if (activeIssueKey && issues.has(activeIssueKey)) {
            const existing = issues.get(activeIssueKey);
            if (existing)
                existing.note = trimmed;
            noteDirty = false;
            refreshIssues();
            persistDraft();
            get('feedback').textContent = trimmed ? '备注已自动保存' : '备注已清空（问题标记保留）';
        }
        else {
            noteDirty = Boolean(trimmed);
            get('feedback').textContent = noteDirty ? '点上方任一标签立即归类，切换图层时也会自动记为「其他问题」' : '';
        }
    };
    function select(el, existing) {
        flushPendingNote();
        selected?.classList.remove('selected');
        selected = el;
        get('empty').hidden = Boolean(el);
        get('reveal').hidden = Boolean(el) || !slots.some(s => s.classList.contains('is-off'));
        get('inspector').hidden = get('mark').hidden = !el;
        get('fileError').hidden = true;
        if (!el) {
            activeIssueKey = '';
            noteDirty = false;
            note.value = '';
            syncMarkUi('');
            return;
        }
        el.classList.add('selected');
        layerPicker.value = String(slots.indexOf(el));
        tab(false);
        get('slots').scrollTop = 0;
        const d = el.dataset, kind = d.slotKind ?? '', details = get('details');
        get('slotTitle').textContent = types[kind] ?? kind;
        details.replaceChildren();
        if (d.layerPath)
            row(details, '图层路径', d.layerPath);
        if (d.layerId)
            row(details, 'layerId', d.layerId);
        row(details, '屏号', '第 ' + d.screenIndex + ' 屏');
        get('textTools').hidden = kind !== 'TEXT';
        get('imageTools').hidden = kind !== 'IMAGE_SLOT';
        get('hideDecoration').hidden = kind !== 'DECORATION';
        get('protection').hidden = kind !== 'STATIC_PROTECTED';
        if (kind === 'TEXT') {
            row(details, '字号', el.style.fontSize);
            const stack = (d.fallback || '').split(',').map(s => s.trim().replace(/^'|'$/g, '')).filter(Boolean);
            const targetFont = stack[0] || '系统默认';
            const fallbackNote = stack.length > 1 ? targetFont + '（回退：' + stack.slice(1, 3).join(' / ') + '）' : targetFont;
            row(details, '字体替换', (d.font || '原字体未知') + ' → ' + fallbackNote);
            copy.value = el.textContent ?? '';
        }
        else if (kind === 'STATIC_PROTECTED') {
            get('protection').textContent = (run?.reasons[Number(d.screenIndex)] ?? '还原风险较高') + '。为保留原稿效果，本屏使用原合成图，未拆分文字和图片。';
        }
        else {
            if (kind === 'IMAGE_SLOT')
                row(details, '来源', sources[d.slotSource ?? ''] ?? '独立图片层');
            row(details, '像素尺寸', d.pixelWidth + ' × ' + d.pixelHeight);
            row(details, '混合模式', d.blend ?? 'normal');
        }
        labels(trials.get(nodeKey(el)) ?? {});
        const current = layerIssues(el);
        const chosen = existing && current.some(item => issueKey(item) === issueKey(existing))
            ? existing : current.at(-1);
        activeIssueKey = chosen ? issueKey(chosen) : '';
        note.value = chosen?.note ?? '';
        noteDirty = false;
        syncMarkUi(current.length ? '本层已标记 ' + current.length + ' 项（点标签可增删）' : '');
    }
    stage.onclick = event => select(event.target instanceof Element ?
        event.target.closest('[data-slot-kind]') ?? undefined : undefined);
    on('unselect', () => select());
    on('reveal', () => {
        for (const slot of slots) {
            const trial = trials.get(nodeKey(slot));
            if (!trial?.hidden)
                continue;
            trial.hidden = false;
            applyTrial(slot, trial);
        }
        get('reveal').hidden = true;
        layout();
    });
    function focusSlot(el, issue) {
        select(el, issue);
        if (el.classList.contains('is-off'))
            change({ hidden: false });
        const box = el.getBoundingClientRect(), pane = right.getBoundingClientRect();
        right.scrollTop += box.top - pane.top - Math.max(12, (pane.height - box.height) / 2);
        right.scrollLeft += box.left - pane.left - Math.max(12, (pane.width - box.width) / 2);
    }
    layerPicker.onchange = () => {
        const el = slots[Number(layerPicker.value)];
        if (el)
            focusSlot(el);
    };
    function resolveIssueSlot(issue) {
        const direct = slots[issue.nodeIndex];
        if (direct && Number(direct.dataset.screenIndex) === issue.screenIndex &&
            (direct.dataset.slotKind ?? '') === issue.slotKind &&
            (direct.dataset.layerId ?? '') === issue.layerId) {
            return direct;
        }
        return slots.find(s => Number(s.dataset.screenIndex) === issue.screenIndex &&
            (s.dataset.slotKind ?? '') === issue.slotKind &&
            (s.dataset.layerId ?? '') === issue.layerId) ?? direct;
    }
    function refreshIssues() {
        const badge = get('badge'), list = get('issues');
        get('ticketCount').textContent = badge.textContent = String(issues.size);
        badge.hidden = issues.size === 0;
        list.replaceChildren();
        if (!issues.size)
            list.textContent = '暂无标记';
        for (const issue of issues.values()) {
            const button = document.createElement('button'), caption = document.createElement('small');
            button.textContent = issue.presetLabel;
            caption.textContent = [issue.sampleSlug, issue.width + ' px', '第 ' + issue.screenIndex + ' 屏', issue.layerId].filter(Boolean).join(' · ');
            button.append(caption);
            if (issue.note) {
                const preview = document.createElement('span');
                preview.className = 'issue-note';
                preview.textContent = issue.note;
                button.append(preview);
            }
            button.onclick = () => {
                if (issue.sampleIndex !== sampleIndex || run?.width !== issue.width)
                    show(issue.sampleIndex, issue.width);
                const el = resolveIssueSlot(issue);
                if (el)
                    focusSlot(el, issue);
            };
            list.append(button);
        }
    }
    on('cancel', () => {
        if (!selected)
            return;
        const existing = layerIssues(selected);
        for (const item of existing)
            issues.delete(issueKey(item));
        activeIssueKey = '';
        note.value = '';
        noteDirty = false;
        refreshIssues();
        persistDraft();
        syncMarkUi(existing.length ? '已取消本层 ' + existing.length + ' 条标记' : '');
    });
    tester.oninput = () => persistDraft();
    const checks = all('#checks fieldset');
    checks.forEach((field, i) => {
        field.onchange = event => {
            if (!(event.target instanceof HTMLInputElement))
                return;
            const result = answers.get(viewKey()) ?? [];
            result[i] = event.target.value;
            answers.set(viewKey(), result);
            persistDraft();
        };
    });
    on('clearDraft', () => {
        if (!hasAnyDraft())
            return;
        if (!window.confirm('确定清空当前所有标记、打卡记录和测试人姓名吗？此操作无法撤销。'))
            return;
        issues.clear();
        answers.clear();
        tester.value = '';
        for (const field of checks)
            for (const radio of field.querySelectorAll('input'))
                radio.checked = false;
        activeIssueKey = '';
        note.value = '';
        noteDirty = false;
        persistDraft();
        refreshIssues();
        syncMarkUi('');
        get('exportFeedback').textContent = '已清空全部记录';
    });
    function show(index, width) {
        const next = data.samples[index];
        if (!next)
            return;
        const sameSample = next === sample;
        if (sameSample && width === run?.width)
            return;
        const anchor = sameSample && run ? right.scrollTop / (scale * run.width) : 0;
        select();
        sampleIndex = index;
        sample = next;
        run = sample.renders.find(r => r.width === width)
            ?? sample.renders.find(r => r.width === sample.width)
            ?? sample.renders[0];
        if (samplePicker)
            samplePicker.value = String(index);
        for (const button of widths) {
            const w = Number(button.dataset.width);
            button.toggleAttribute('disabled', !sample.renders.some(r => r.width === w));
            press(button, run?.width === w);
        }
        for (const button of all('#toggles button')) {
            button.toggleAttribute('disabled', !run || (button.dataset.toggle === 'cuts' && !run.cuts.length));
        }
        originalFrame.hidden = !sample.preview;
        get('noPreview').hidden = Boolean(sample.preview);
        if (!sameSample) {
            if (sample.preview)
                original.src = imageSrc(sample.preview);
            else
                original.removeAttribute('src');
        }
        liveFrame.hidden = !run;
        get('blocked').hidden = Boolean(run);
        get('blockedReason').textContent = sample.reason === 'PSB_FORMAT_DEFERRED_TO_SIDECAR' ?
            'PSB 暂不支持分层渲染，未生成槽位或切片。' : '暂不支持此文件格式，未生成槽位或切片。';
        stage.replaceChildren();
        if (run) {
            const view = get('view-' + index + '-' + run.width).content.cloneNode(true);
            for (const img of view.querySelectorAll('img')) {
                const path = img.getAttribute('src') ?? '';
                img.setAttribute('src', imageSrc(path));
                imageSources.set(img, imageSrc(path));
            }
            stage.style.width = run.width + 'px';
            stage.append(view);
        }
        slots = all('[data-slot-kind]', stage);
        layerPicker.replaceChildren();
        slots.forEach((el, i) => {
            const d = el.dataset;
            const label = [d.screenIndex + ' 屏', types[d.slotKind ?? ''], d.layerPath || d.layerId].filter(Boolean).join(' · ');
            layerPicker.add(new Option(label, String(i)));
            if (d.slotKind === 'TEXT')
                originalNodes.set(el, Array.from(el.childNodes));
            const trial = trials.get(nodeKey(el));
            if (trial)
                applyTrial(el, trial);
        });
        get('reveal').hidden = !slots.some(s => s.classList.contains('is-off'));
        const counts = get('counts');
        counts.replaceChildren();
        get('hint').textContent = run ? '点击中栏任意文字、图片或保护屏检视/试改' : '此格式暂不支持分层验收';
        if (run) {
            for (const [key, name] of Object.entries(types))
                row(counts, name, slots.filter(el => el.dataset.slotKind === key).length);
            row(counts, '切片', run.cuts.length || '未切片');
        }
        checks.forEach((field, i) => {
            field.toggleAttribute('disabled', !run || (i === 3 && !run.cuts.length));
            for (const radio of field.querySelectorAll('input'))
                radio.checked = answers.get(viewKey())?.[i] === radio.value;
        });
        layout();
        left.scrollTop = right.scrollTop = anchor * scale * (run?.width ?? 0);
        left.scrollLeft = right.scrollLeft = 0;
    }
    if (samplePicker)
        samplePicker.onchange = () => show(Number(samplePicker.value), run?.width);
    for (const button of widths)
        button.onclick = () => show(sampleIndex, Number(button.dataset.width));
    if (document.getElementById('demos')) {
        on('openDemos', () => get('demos').showModal());
        on('closeDemos', () => get('demos').close());
    }
    function exportTicket() {
        flushPendingNote();
        const checkedCount = countAnswers();
        const exportFeedback = get('exportFeedback');
        if (issues.size === 0 && checkedCount === 0) {
            if (!window.confirm('当前还没有标记任何问题，人眼验收也全部未打卡，导出的整改单会是空白的。\n\n提示：点中栏任意文字、图片或保护屏，再点右侧「一键标记错误」的标签即可自动记录。\n\n仍要导出空白整改单吗？')) {
                exportFeedback.textContent = '已取消导出空白整改单';
                return;
            }
        }
        else if (issues.size === 0 && hasProblemAnswer()) {
            if (!window.confirm('你在人眼验收中勾选了「有问题」，但当前「已标记问题」为 0 条。\n\n建议先点击对应图层并点选错误标签，方便开发定位。仍要现在导出吗？')) {
                exportFeedback.textContent = '已取消导出，可先点图层标记具体问题';
                return;
            }
        }
        const md = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/[\\*[\]`#|]/g, '\\$&').replace(/[\r\n]+/g, ' / ');
        const lines = ['# CreateAll 渲染整改单', '', '测试人　' + md(tester.value.trim() || '未填写'),
            '', '## 人眼验收'];
        data.samples.forEach((s, i) => {
            lines.push('', '### ' + md(s.name));
            if (s.special)
                lines.push('', 'SPECIAL_FORMAT · 不适用');
            for (const r of s.renders) {
                lines.push('', '#### ' + r.width + ' px');
                const result = answers.get(i + '/' + r.width);
                data.questions.forEach((q, j) => lines.push('- ' + q + '　' +
                    (j === 3 && !r.cuts.length ? '未切片' : result?.[j] ?? '未打卡')));
            }
        });
        lines.push('', '## 已标记问题 (' + issues.size + ')');
        let number = 0;
        for (const issue of issues.values()) {
            lines.push('', '### ' + ++number + ' · ' + md(issue.presetLabel));
            for (const key of ['sampleSlug', 'width', 'screenIndex', 'slotKind', 'layerId', 'layerPath', 'bbox', 'renderMode', 'presetLabel', 'note']) {
                const value = issue[key];
                lines.push('- ' + key + ': ' + md(typeof value === 'object' ? JSON.stringify(value) : String(value)));
            }
        }
        const blob = new Blob([lines.join('\n') + '\n'], { type: 'text/markdown;charset=utf-8' });
        const anchor = document.createElement('a');
        anchor.href = URL.createObjectURL(blob);
        anchor.download = 'createall-render-sync-ticket.md';
        document.body.append(anchor);
        anchor.click();
        anchor.remove();
        setTimeout(() => URL.revokeObjectURL(anchor.href), 1000);
        exportFeedback.textContent = '已导出整改单（共 ' + issues.size + ' 条问题，' + checkedCount + ' 项已打卡）';
    }
    on('exportTop', exportTicket);
    on('exportBottom', exportTicket);
    window.addEventListener('pagehide', event => {
        if (!event.persisted)
            for (const trial of trials.values())
                if (trial.image)
                    URL.revokeObjectURL(trial.image);
    });
    restoreDraft();
    refreshIssues();
    updateClearButton();
    show(0);
}
//# sourceMappingURL=report-client.js.map