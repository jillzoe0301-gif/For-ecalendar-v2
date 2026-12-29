var WORKER_IDENTITIES = [
	"藍領",
	"白領",
	"雙語",
	"中階"
];
function isWorkerIdentity(value) {
	return WORKER_IDENTITIES.includes(value);
}
function roleLabel(role) {
	const key = (role || "").normalize("NFKC").replace(/\s/g, "");
	if ([
		"一般",
		"一般移工",
		"藍領",
		"藍領移工"
	].includes(key)) return "藍領";
	if ([
		"白領",
		"白領人員",
		"白領移工"
	].includes(key)) return "白領";
	if ([
		"雙語",
		"雙語人員",
		"雙語翻譯"
	].includes(key)) return "雙語";
	if ([
		"中階",
		"中階技術人力",
		"外國技術人力"
	].includes(key)) return "中階";
	return key || "待確認";
}
function caseIdentity(c) {
	return isWorkerIdentity(c.review.identityOverride) ? c.review.identityOverride : roleLabel(c.source.role);
}
function excludedService(service) {
	return service?.normalize("NFKC").replace(/\s/g, "") === "劉郁麟";
}
function isNonEvaluation(c) {
	return excludedService(c.source.service) || c.review.nonEvaluation === true;
}
function assessmentListKind(c) {
	return isNonEvaluation(c) ? "nonEvaluation" : ["白領", "雙語"].includes(caseIdentity(c)) ? "identityExempt" : "assessment";
}
function requiresAssessment(c) {
	return assessmentListKind(c) === "assessment";
}
function assignmentEmployerKey(value) {
	return (value || "").normalize("NFKC").trim().replace(/^[a-z]+\d{5,}(?:[-_]\d+)?\s+/i, "").replace(/\s+/g, "").toLowerCase().replace(/\((?:接|遞)[^)]*\)/g, "").replace(/[-－]/g, "");
}
//#endregion
//#region lib/roster-year.ts
var validAssessmentYear = (v) => typeof v === "number" && Number.isInteger(v) && v >= 1912 && v <= 9999;
function rosterYears(source) {
	const explicit = (Array.isArray(source.assessmentYears) ? source.assessmentYears : []).filter(validAssessmentYear);
	const legacy = Number((source.lastSeenMonth || "").slice(0, 4));
	return explicit.length ? [...new Set(explicit)].sort((a, b) => a - b) : validAssessmentYear(legacy) ? [legacy] : [];
}
function caseInRosterYear(c, year) {
	const years = rosterYears(c.source);
	return !years.length || years.includes(year);
}
//#endregion
//#region lib/exit-rules.ts
var EXIT_DOCUMENT_NAMES = {
	termination: "終止委任",
	transferLetter: "轉出函",
	abscondingLetter: "逃跑函",
	verificationApplication: "驗證申請書",
	departureNotice: "離備函",
	middleSkillPermit: "中階聘可",
	renewalLetter: "續聘函"
};
var EXIT_STATUS_LABELS = {
	active: "服務中",
	departure: "驗證離境",
	termination: "解約",
	transferPending: "轉出中",
	transfer: "轉出",
	transferDeparture: "轉出離境",
	absconding: "逃跑",
	unreturned: "返鄉未歸",
	middleSkill: "轉中階",
	renewal: "續聘",
	change: "任用／身分異動",
	pending: "請確認",
	missing: "本月未出現",
	expired: "聘期到期待確認"
};
function matchExitReason(value) {
	const s = (value || "").normalize("NFKC").replace(/\s+/g, "").replace(/[–—－]/g, "-");
	if (!s || /^(聘僱中|服務中|在職)$/.test(s)) return "active";
	if (/無新雇主承接而出國.*業經廢止聘僱|無新雇主承接.*出國|外國人放棄轉換雇主或工作|放棄轉換雇主或工作/.test(s)) return "transferDeparture";
	if (/轉出到期(?:離境|出境)/.test(s)) return "transfer";
	if (/行蹤不明|行方不明|逃跑/.test(s)) return "absconding";
	if (/返鄉未歸/.test(s)) return "unreturned";
	if (/中途轉中階|聘僱期滿[-:：]?轉中階|^轉中階|^中階聘可/.test(s)) return "middleSkill";
	if (/聘僱期滿[-:：]?續聘|^續聘(?:\(|$)/.test(s)) return "renewal";
	if (/廢止聘可|^轉出中/.test(s)) return "transferPending";
	if (/聘僱關係終止|^驗證離境/.test(s)) return "departure";
	if (/終止委任|^解約/.test(s)) return "termination";
	if (/^轉出(?:後)?(?:離境|出境)/.test(s) && !/未出境/.test(s)) return "transferDeparture";
	if (/^轉出/.test(s)) return "transfer";
	return "pending";
}
//#endregion
//#region lib/engine.ts
var STATUS_LABEL = EXIT_STATUS_LABELS;
({ ...EXIT_DOCUMENT_NAMES });
var ADMIN_PRIMARY_DOC_KEYS = [
	"workerContract",
	"termination",
	"transferLetter",
	"abscondingLetter"
];
var ADMIN_ADDITIONAL_DOC_KEYS = [
	"verificationApplication",
	"departureNotice",
	"middleSkillPermit",
	"renewalLetter"
];
var DEPARTURE_TRAINING_DOC_KEYS = ["departureTraining"];
var LEGACY_DEPARTURE_TRAINING_DOC_KEYS = ["departureTrainingDeclaration", "departureTrainingPhoto"];
[...DEPARTURE_TRAINING_DOC_KEYS, ...LEGACY_DEPARTURE_TRAINING_DOC_KEYS];
[
	...ADMIN_PRIMARY_DOC_KEYS,
	...DEPARTURE_TRAINING_DOC_KEYS,
	...ADMIN_ADDITIONAL_DOC_KEYS
];
function today() {
	return new Intl.DateTimeFormat("sv-SE", {
		timeZone: "Asia/Taipei",
		year: "numeric",
		month: "2-digit",
		day: "2-digit"
	}).format(/* @__PURE__ */ new Date());
}
function validDate(s) {
	if (typeof s !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
	const d = /* @__PURE__ */ new Date(s + "T00:00:00Z");
	return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === s;
}
function addMonths(s, n) {
	if (!validDate(s)) return "";
	const [y, m, d] = s.split("-").map(Number);
	const t = new Date(Date.UTC(y, m - 1 + n, 1));
	const last = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate();
	t.setUTCDate(Math.min(d, last));
	return t.toISOString().slice(0, 10);
}
function addDays(s, n) {
	if (!validDate(s)) return "";
	const d = /* @__PURE__ */ new Date(s + "T00:00:00Z");
	d.setUTCDate(d.getUTCDate() + n);
	return d.toISOString().slice(0, 10);
}
function daysBetween(a, b) {
	return validDate(a) && validDate(b) ? Math.round((Date.parse(b) - Date.parse(a)) / 864e5) : 0;
}
function minDate(...dates) {
	return dates.filter(validDate).sort()[0] || "";
}
function maxDate(...dates) {
	return dates.filter(validDate).sort().at(-1) || "";
}
function labelDate(s) {
	return validDate(s) ? s.replaceAll("-", "/") : "—";
}
function normalizeDepartment(s) {
	const k = (s || "").normalize("NFKC").replace(/\s/g, "");
	if (/^(營一|營一部|營運一|營運一部|一部|第一部|1部|營運第一部)$/.test(k)) return "營一";
	if (/^(營二|營二部|營運二|營運二部|二部|第二部|2部|營運第二部)$/.test(k)) return "營二";
	return "未分部";
}
function departmentForService(service) {
	const name = (service || "").normalize("NFKC").replace(/\s/g, "");
	return name === "劉月琪" ? "營一" : name === "李秀玲" || name === "陳可軒" ? "營二" : void 0;
}
function dept(c) {
	const assigned = departmentForService(c.source.service);
	if (assigned) return assigned;
	const previouslyManual = c.review.department !== void 0 && !c.review.sourceEvidence?.departmentBasis;
	if (c.review.departmentConfirmed || previouslyManual) return normalizeDepartment(c.review.department);
	return c.source.serviceFromEvaluation ? "未分部" : normalizeDepartment(c.source.department);
}
function caseName(c) {
	return c.source.nameZh || c.source.nameEn || "未填姓名";
}
function isTerminal(s) {
	return [
		"departure",
		"termination",
		"transferPending",
		"transfer",
		"transferDeparture",
		"absconding",
		"middleSkill",
		"renewal",
		"change"
	].includes(s);
}
function classifyReason(reason) {
	return matchExitReason(reason);
}
function statusBasis(s) {
	return [
		s.exitDate,
		s.exitReason,
		s.missingSince
	].join("|");
}
var newEntryAppointment = (value) => /^(入|新入境|初次入境|新入國)/.test((value || "").normalize("NFKC").trim());
function serviceStartBasis(c) {
	const s = c.source;
	if (c.review.serviceStart) return {
		date: c.review.serviceStart,
		label: "人工確認服務起日",
		fallback: false
	};
	if (newEntryAppointment(s.appointment)) {
		if (validDate(s.entryDate)) return {
			date: s.entryDate,
			label: "入境日",
			fallback: false
		};
		return {
			date: s.startDate,
			label: "聘起日暫代（入境日待確認）",
			fallback: true
		};
	}
	const a = (s.appointment || "").normalize("NFKC").trim();
	return {
		date: s.startDate,
		label: /^續|續聘/.test(a) ? "續聘日" : /^(轉|外|內)|轉換|中階/.test(a) ? "轉換／任用生效日" : /^(接|自接|自遞)|承接/.test(a) ? "承接日" : "聘起日",
		fallback: false
	};
}
function effectiveStatus(c, cutoff) {
	const r = c.review, s = c.source, effectiveStart = serviceStartBasis(c).date;
	if (r.statusOverride && (!r.statusBasis || r.statusBasis === statusBasis(s))) {
		const st = r.statusOverride, date = r.effectiveExitDate || s.exitDate;
		if (isTerminal(st) && !validDate(date)) return {
			code: "pending",
			date: "",
			detail: "人工確認離管日尚未填寫"
		};
		if (isTerminal(st) && validDate(effectiveStart) && date < effectiveStart) return {
			code: "pending",
			date,
			detail: "人工確認離管日早於服務開始日，請核對期間"
		};
		if (isTerminal(st) && date > cutoff) return {
			code: "active",
			date,
			detail: `預計 ${STATUS_LABEL[st]}`
		};
		return {
			code: st,
			date,
			detail: r.statusNote || "人工確認"
		};
	}
	const st = classifyReason(s.exitReason);
	const effectiveEnd = r.serviceEnd || s.endDate;
	if (validDate(effectiveStart) && validDate(effectiveEnd) && effectiveEnd < effectiveStart) return {
		code: "pending",
		date: effectiveEnd,
		detail: "工作期限早於聘起／服務開始日，需確認"
	};
	if (isTerminal(st) && validDate(s.exitDate) && validDate(effectiveStart) && s.exitDate < effectiveStart) return {
		code: "pending",
		date: s.exitDate,
		detail: `${s.exitReason}：離管日早於聘起／服務開始日，需確認`
	};
	if (validDate(s.exitDate) && s.exitDate > cutoff) return {
		code: "active",
		date: s.exitDate,
		detail: `後續異動：${s.exitReason || "待確認"}`
	};
	if (isTerminal(st)) return validDate(s.exitDate) ? {
		code: st,
		date: s.exitDate,
		detail: s.exitReason
	} : {
		code: "pending",
		date: "",
		detail: `${s.exitReason}／離管日期待補`
	};
	if (st === "unreturned") return {
		code: st,
		date: s.exitDate,
		detail: s.exitReason || "返鄉未歸，實際服務終止日待確認"
	};
	if (st === "pending" || validDate(s.exitDate) && st === "active") return {
		code: "pending",
		date: s.exitDate,
		detail: s.exitReason || "有離管日、原因待確認"
	};
	if (s.missingSince && s.missingSince <= cutoff.slice(0, 7)) return {
		code: "missing",
		date: "",
		detail: `自 ${s.missingSince} 名單未出現；尚未確認原因`
	};
	if (validDate(s.endDate) && s.endDate < cutoff && !r.serviceEnd) return {
		code: "expired",
		date: s.endDate,
		detail: "工作期限已到；請確認續聘、轉出或離管"
	};
	return {
		code: "active",
		date: "",
		detail: "依最近名單"
	};
}
function period(c, year, asOf, includeFuture = false) {
	const yStart = `${year}-01-01`, yEnd = `${year}-12-31`, st = effectiveStatus(c, asOf);
	const startBasis = serviceStartBasis(c), start = startBasis.date;
	const actualEnd = isTerminal(st.code) && validDate(st.date) ? st.date : "";
	const provisionalEnd = c.review.serviceEnd || c.source.endDate;
	const stop = minDate(actualEnd, provisionalEnd);
	const end = minDate(asOf, yEnd, stop);
	const from = maxDate(yStart, start);
	const issue = validDate(start) && (validDate(provisionalEnd) && provisionalEnd < start || st.code === "pending" && validDate(st.date) && st.date < start && isTerminal(classifyReason(c.source.exitReason)) || validDate(actualEnd) && actualEnd < start);
	const future = includeFuture && !issue && validDate(start) && start > asOf && start >= yStart && start <= yEnd && (!stop || stop >= start);
	return {
		start,
		startBasis,
		stop,
		from,
		end,
		yStart,
		yEnd,
		status: st,
		inScope: future || issue || (!validDate(start) || start <= minDate(yEnd, asOf)) && (!stop || stop >= yStart) && (!validDate(start) || !end || end >= start),
		issue,
		known: future || !issue && validDate(start) && validDate(end) && end >= from
	};
}
function recordIncludes(r, t) {
	return r.audience === t || r.audience === "both";
}
function contentReviewStatus(r) {
	if (r.contentReview) return r.contentReview;
	return r.checks.process && r.checks.result && r.reviewedAt ? "ok" : "pending";
}
function recordSubmitted(r) {
	return typeof r.recordSubmitted === "boolean" ? r.recordSubmitted : validDate(r.submittedAt) && r.submittedAt >= r.date;
}
function evidenceGaps(r, _t) {
	const out = [];
	if (!recordSubmitted(r)) out.push(r.sourceImport ? "原表未提供繳交狀況，待確認" : "紀錄單未繳交");
	if (r.method === "unverified") out.push("服務方式待確認");
	const content = contentReviewStatus(r);
	if (content === "pending") out.push("內容尚未確認 OK");
	if (content === "adjust") out.push("內容需調整" + (r.adjustmentNote?.trim() ? "：" + r.adjustmentNote.trim() : ""));
	return out;
}
function recordComplete(r, t) {
	return !r.voidReason && recordIncludes(r, t) && validDate(r.date) && evidenceGaps(r, t).length === 0;
}
var targetsOf = (r) => r.audience === "both" ? ["worker", "employer"] : [r.audience];
var rule = (code, text, tone = "neutral", method) => ({
	code,
	text,
	tone,
	counts: !!method,
	method
});
var handoverAppointment = (value) => /^(入|續|接|自接|自遞|轉|外|內|新入境|承接|初次入境)/.test((value || "").normalize("NFKC").trim());
function potentialHandover(c, date) {
	if (!validDate(date) || !handoverAppointment(c.source.appointment)) return false;
	const s = c.source, anchors = [serviceStartBasis(c).date, s.startDate];
	if (newEntryAppointment(s.appointment)) anchors.push(s.entryDate);
	return [c.review.sourceEvidence?.frequency?.handover, c.review.serviceDeliveryDate?.date || s.allHandover?.date].some((d) => validDate(d) && date === d) || anchors.some((a) => validDate(a) && (date === a || date === addDays(a, 1)));
}
function uniqueDates(ds) {
	return [...new Set(ds.filter(validDate))].sort();
}
function phoneBucket(c, date) {
	const start = serviceStartBasis(c).date;
	if (!validDate(start) || !validDate(date) || date < start) return;
	const six = addMonths(start, 6), one = addMonths(start, 12);
	if (date <= six) return {
		key: "firstHalf",
		label: "前半年",
		from: start,
		to: six,
		limit: 0
	};
	if (date <= one) return {
		key: "secondHalf",
		label: "後半年",
		from: addDays(six, 1),
		to: one,
		limit: 2
	};
	const y = date.slice(0, 4);
	return {
		key: "later:" + y,
		label: "滿一年後",
		from: maxDate(addDays(one, 1), y + "-01-01"),
		to: y + "-12-31",
		limit: 1
	};
}
function phoneQuotaAt(c, records, date, excludingId = "", asOf = today()) {
	const bucket = phoneBucket(c, date);
	if (!bucket) return;
	const p = period(c, Number(asOf.slice(0, 4)), asOf);
	const dates = uniqueDates(records.filter((r) => r.caseId === c.id && r.id !== excludingId && !r.voidReason && r.periodic && r.method === "phone" && validDate(r.date) && r.date >= bucket.from && r.date <= bucket.to && r.date >= p.start && (!p.stop || r.date <= p.stop) && r.date <= asOf).map((r) => r.date));
	return {
		...bucket,
		dates,
		used: dates.length
	};
}
function servicePolicy(c, records, asOf) {
	const p = period(c, Number(asOf.slice(0, 4)), asOf);
	const decisions = /* @__PURE__ */ new Map();
	const phoneDatesByBucket = /* @__PURE__ */ new Map();
	const firstByYear = /* @__PURE__ */ new Map();
	const candidates = /* @__PURE__ */ new Map();
	const put = (r, t, d) => {
		if (!decisions.has(r.id)) decisions.set(r.id, {});
		decisions.get(r.id)[t] = d;
	};
	const all = (r, d) => targetsOf(r).forEach((t) => put(r, t, d));
	for (const r of records.filter((r) => r.caseId === c.id)) {
		if (r.voidReason) {
			all(r, rule("void", "已作廢"));
			continue;
		}
		if (r.method === "handover") {
			all(r, rule("handover", "送工／交工不列計"));
			continue;
		}
		if (validDate(r.date) && potentialHandover(c, r.date) && (r.method === "unverified" || r.method === "visit" && !r.independentVisit)) {
			all(r, rule("handoverReview", "疑似送工・待核不列計", "amber"));
			continue;
		}
		if (!validDate(p.start) || p.issue || !validDate(r.date)) {
			all(r, rule("periodPending", "期間或日期待確認", "amber"));
			continue;
		}
		if (r.date < p.start || p.stop && r.date > p.stop) {
			all(r, rule("outside", "不在有效期間", "red"));
			continue;
		}
		if (r.date > asOf) {
			all(r, rule("future", "基準日後"));
			continue;
		}
		if (!r.periodic || ![
			"visit",
			"phone",
			"unverified"
		].includes(r.method)) {
			all(r, rule("nonperiodic", "非定期／不列計"));
			continue;
		}
		if (!candidates.has(r.date)) candidates.set(r.date, []);
		candidates.get(r.date).push(r);
	}
	for (const [date, group] of [...candidates.entries()].sort(([a], [b]) => a.localeCompare(b))) {
		const y = date.slice(0, 4), first = firstByYear.get(y) || {}, countedToday = {};
		firstByYear.set(y, first);
		for (const r of group.filter((r) => r.method === "visit")) for (const t of targetsOf(r)) {
			put(r, t, rule("visit", "親訪", "green", "visit"));
			countedToday[t] = "visit";
		}
		const phones = group.filter((r) => r.method === "phone").sort((a, b) => a.id.localeCompare(b.id));
		const bucket = phoneBucket(c, date);
		for (const r of phones) {
			const ts = targetsOf(r);
			if (!bucket || bucket.limit === 0) {
				all(r, rule("firstPhone", "任用前半年（前3次）必須親訪，電訪不列計", "red"));
				continue;
			}
			if (ts.some((t) => countedToday[t] === "visit" || countedToday[t] === "phone")) {
				all(r, rule("duplicateDate", "同日已有定期服務，不重複計次", "amber"));
				continue;
			}
			if (bucket.key.startsWith("later:") && ts.some((t) => !first[t])) {
				all(r, rule("firstPhone", "滿一年後沿用原規則：年度首次定期必須親訪", "red"));
				continue;
			}
			const used = phoneDatesByBucket.get(bucket.key) || /* @__PURE__ */ new Set();
			if (!used.has(date) && used.size >= bucket.limit) {
				all(r, rule("phoneLimit", bucket.key === "secondHalf" ? "任用後半年合計限兩次電訪，超出不列計" : "滿一年後年度限一次電訪，超出不列計", "red"));
				continue;
			}
			used.add(date);
			phoneDatesByBucket.set(bucket.key, used);
			for (const t of ts) {
				put(r, t, rule("phone", bucket.key === "secondHalf" ? "電訪（後半年限2次）" : "電訪（滿一年後年度限1次）", "green", "phone"));
				countedToday[t] = "phone";
			}
		}
		for (const r of group.filter((r) => r.method === "unverified")) for (const t of targetsOf(r)) {
			if (countedToday[t] === "visit" || countedToday[t] === "phone") {
				put(r, t, rule("duplicateDate", "同日已有定期紀錄，不重複計次", "amber"));
				continue;
			}
			if (phones.some((x) => recordIncludes(x, t))) {
				put(r, t, rule("methodConflict", "同日另有電訪紀錄，服務方式待核", "amber"));
				continue;
			}
			put(r, t, rule("unverified", "表列日期・方式待核", "amber", "unverified"));
			countedToday[t] = "unverified";
		}
		for (const t of ["worker", "employer"]) if (!first[t] && countedToday[t]) first[t] = countedToday[t];
	}
	return {
		decisions,
		phoneDatesByBucket,
		firstByYear
	};
}
var checkableServiceDate = (r) => !r.voidReason && r.periodic && [
	"visit",
	"phone",
	"unverified"
].includes(r.method);
function dateExclusion(p, r, year, asOf, allowPriorWindow = false) {
	if (!checkableServiceDate(r) || !validDate(r.date)) return;
	if (validDate(p.start) && r.date < p.start) return {
		kind: "outside",
		label: "期間外",
		text: "服務日早於有效服務起日 " + labelDate(p.start) + "，不列計",
		tone: "red"
	};
	if (validDate(p.stop) && r.date > p.stop) return {
		kind: "outside",
		label: "期間外",
		text: "服務日晚於有效服務迄日／離管日 " + labelDate(p.stop) + "，不列計",
		tone: "red"
	};
	if (r.date.slice(0, 4) !== String(year) && !allowPriorWindow) return {
		kind: "assessment",
		label: "年度外",
		text: "日期不在 " + (year - 1911) + " 年評鑑年度，不列本年度次數",
		tone: "red"
	};
	if (r.date > asOf) return {
		kind: "assessment",
		label: "基準後",
		text: "日期晚於評鑑基準日 " + labelDate(asOf) + "，暫不列計",
		tone: "red"
	};
	if (!p.known) return {
		kind: "period",
		label: "期間待核",
		text: "有效服務期間尚未確認，請先核對聘期／離管日期",
		tone: "amber"
	};
}
function nominalDueCount(anchor, from, to, months) {
	if (!validDate(anchor) || !validDate(from) || !validDate(to)) return 0;
	let count = 0;
	for (let k = 1; k < 1200; k++) {
		const due = addMonths(anchor, k * months);
		if (!due || due > to) break;
		if (due >= from) count++;
	}
	return count;
}
function rolling(start, from, end, allDates, months, warningDays, stop, asOf) {
	const ds = uniqueDates(allDates).filter((d) => d >= start && d <= end);
	const prior = ds.filter((d) => d < from).at(-1) || "";
	const boundaryUnknown = start < from && !prior;
	const anchor0 = prior || (boundaryUnknown ? addDays(from, -1) : start);
	let anchor = anchor0;
	const gaps = [];
	const inYear = ds.filter((d) => d >= from);
	for (const d of inYear) {
		const due = addMonths(anchor, months);
		if (d > due) gaps.push({
			due,
			actual: d,
			detail: boundaryUnknown && anchor === anchor0 ? "以年度初暫估基準仍超期" : "超過上次服務後兩個月"
		});
		anchor = d;
	}
	const nextDue = addMonths(anchor, months);
	const ended = !!stop && stop <= asOf;
	if (nextDue && nextDue < end) gaps.push({
		due: nextDue,
		actual: "",
		detail: "截至基準日尚無期限內紀錄"
	});
	if (nextDue === end && ended && stop === end) gaps.push({
		due: nextDue,
		actual: "",
		detail: "服務關係已結束，最後到期紀錄待補"
	});
	const expected = nominalDueCount(anchor0, from, end, months);
	const nextApplicable = nextDue && (!stop || nextDue <= stop);
	let frequency = "正常";
	if (gaps.length) frequency = "逾期／缺紀錄";
	else if (boundaryUnknown) frequency = "前次紀錄待補";
	else if (nextApplicable && nextDue === end) frequency = "今日到期";
	else if (ended) frequency = "期間結束";
	else if (nextApplicable && daysBetween(end, nextDue) >= 0 && daysBetween(end, nextDue) <= warningDays) frequency = "即將到期";
	else if (!inYear.length && expected === 0) frequency = "尚未達期";
	return {
		last: inYear.at(-1) || prior,
		nextDue: nextApplicable ? nextDue : "",
		expected,
		actualCount: inYear.length,
		gaps,
		boundaryUnknown,
		frequency,
		inYear,
		prior
	};
}
function firstServiceDeadline(hireStart) {
	return addDays(hireStart, 59);
}
var ordinaryFirstYearDue = (start) => [firstServiceDeadline(start), ...[
	4,
	6,
	8,
	10,
	12
].map((m) => addMonths(start, m))];
function nominalServiceDeadlines(hireStart, from, to) {
	if (!validDate(hireStart) || !validDate(from) || !validDate(to) || to < from) return [];
	const dates = ordinaryFirstYearDue(hireStart);
	for (let months = 14; months < 2400; months += 2) {
		const due = addMonths(hireStart, months);
		if (!validDate(due) || due > to) break;
		dates.push(due);
	}
	return dates.filter((d) => validDate(d) && d >= from && d <= to);
}
function earlyExitFirstDeadline(_c, p) {
	const ordinary = firstServiceDeadline(p.start);
	return p.known && isTerminal(p.status.code) && validDate(p.status.date) && validDate(p.start) && validDate(p.stop) && validDate(ordinary) && p.stop >= p.start && p.stop < ordinary ? p.stop : "";
}
function fixedServiceWindows(c, p) {
	if (!validDate(p.start)) return [];
	const due = ordinaryFirstYearDue(p.start), early = earlyExitFirstDeadline(c, p);
	return due.map((date, i) => ({
		cycleNumber: i + 1,
		from: i ? addDays(due[i - 1], 1) : p.start,
		due: i === 0 && early ? early : date,
		phase: i < 3 ? "firstHalf" : "secondHalf",
		visitRequired: i < 3,
		earlyExit: i === 0 && !!early
	}));
}
function annualFixedWindows(c, p) {
	return fixedServiceWindows(c, p).filter((w) => w.from >= p.yStart && w.from <= p.yEnd && (!p.stop || w.due <= p.stop));
}
function annualServiceCutoff(p, asOf) {
	return minDate(asOf >= p.yEnd ? maxDate(asOf, today()) : asOf, p.stop);
}
function allOngoingWindows(p) {
	const anniversary = addMonths(p.start, 12);
	const all = nominalServiceDeadlines(p.start, addDays(anniversary, 1), addMonths(p.yEnd, 3)).filter((d) => d > anniversary);
	return all.map((due, i) => ({
		from: addDays(i ? all[i - 1] : anniversary, 1),
		due
	}));
}
function annualOngoingWindows(p) {
	return allOngoingWindows(p).filter((w) => w.from >= p.yStart && w.from <= p.yEnd && (!p.stop || w.due <= p.stop));
}
function belongsToPriorCycle(c, p, date) {
	if (!validDate(p.start) || p.start >= p.yStart || date < p.yStart || date > p.yEnd) return false;
	return [...fixedServiceWindows(c, p), ...allOngoingWindows(p)].some((w) => w.from < p.yStart && w.due >= p.yStart && date >= w.from && date <= w.due);
}
function ongoingInitialDeadline(p, prior) {
	const anniversary = addMonths(p.start, 12), from = maxDate(p.from, addDays(anniversary, 1));
	const ordinary = addMonths(anniversary, 2);
	let due = prior ? addMonths(prior, 2) : ordinary;
	if (!due || due <= anniversary) due = ordinary;
	const boundaryUnknown = from > addDays(anniversary, 1) && (!prior || due < p.yStart);
	if (boundaryUnknown) due = nominalServiceDeadlines(p.start, from, p.yEnd).find((d) => d > anniversary) || addMonths(addDays(from, -1), 2);
	return {
		due,
		boundaryUnknown
	};
}
function personalWindows(c, p, records, eligible, t) {
	if (!p.known) return {
		windows: [],
		note: "服務期間待確認"
	};
	const all = uniqueDates(records.filter((r) => r.method === "visit" && recordIncludes(r, t)).map((r) => r.date));
	const ev = uniqueDates(eligible.filter((r) => r.method === "visit" && recordIncludes(r, t)).map((r) => r.date));
	const provisional = uniqueDates(records.filter((r) => r.method === "unverified" && recordIncludes(r, t)).map((r) => r.date));
	const windows = [], horizon = minDate(p.yEnd, p.stop);
	function push(label, from, due, phase) {
		if (!validDate(from) || !validDate(due) || due < from || due < p.from || p.stop && due > p.stop || from > horizon) return;
		const knownActual = all.find((d) => d >= from && d <= due) || "";
		const pendingActual = provisional.find((d) => d >= from && d <= due) || "";
		const actual = knownActual || pendingActual, checked = ev.find((d) => d >= from && d <= due) || "";
		const end = due > p.yEnd ? annualServiceCutoff(p, p.end) : p.end;
		const state = checked ? "complete" : actual ? "unverified" : due > end ? "future" : due === end && (!p.stop || p.stop > end) ? "pending" : "missing";
		windows.push({
			label,
			from,
			due,
			actual,
			eligible: checked,
			methodPending: !knownActual && !!pendingActual,
			state,
			phase
		});
	}
	for (const w of annualFixedWindows(c, p).filter((w) => w.visitRequired)) push("第 " + w.cycleNumber + " 次親訪", w.from, w.due, "firstHalf");
	const halfFrom = addDays(addMonths(p.start, 6), 1);
	const halfDue = minDate(addMonths(p.start, 12), p.stop);
	if (halfDue >= addMonths(p.start, 8)) push("後半年至少一次親訪", halfFrom, halfDue, "secondHalf");
	if (!(newEntryAppointment(c.source.appointment) && !/中階|技術/.test(caseIdentity(c)))) for (let i = 2; i < 100; i++) {
		const from = addDays(addMonths(p.start, i * 6), 1), due = addMonths(p.start, (i + 1) * 6);
		if (!from || from > horizon) break;
		push("滿一年後半年親訪", from, due, "ongoing");
	}
	return {
		windows,
		note: "前3次依起算日＋59天、4個月、6個月各親訪一次；滿6個月後至滿一年至少1次親訪，其他兩次可電訪。滿一年後沿用原定期規則。"
	};
}
function emptySchedule(frequency) {
	return {
		slots: [],
		last: "",
		nextDue: "",
		expected: 0,
		dueExpected: 0,
		actualCount: 0,
		gaps: [],
		boundaryUnknown: false,
		frequency,
		inYear: [],
		prior: "",
		firstDue: "",
		earlyExitFirstDue: "",
		nominalDates: [],
		timelyDates: []
	};
}
function buildServiceSchedule(c, p, records, eligible, warningDays, asOf, priorClaimed = "") {
	if (!p.known) return emptySchedule("服務期間待確認");
	const horizon = minDate(p.yEnd, p.stop), cutoff = annualServiceCutoff(p, asOf), ended = !!p.stop && p.stop <= cutoff;
	const matching = /* @__PURE__ */ new Map(), verifiedIds = new Set(eligible.map((r) => r.id));
	for (const r of records) {
		if (!matching.has(r.date)) matching.set(r.date, []);
		matching.get(r.date).push(r);
	}
	const dates = uniqueDates(records.map((r) => r.date)), fixed = annualFixedWindows(c, p), ongoingWindows = annualOngoingWindows(p);
	const inYear = dates.filter((d) => d >= p.from && d <= p.end && d !== priorClaimed && !belongsToPriorCycle(c, p, d)), prior = dates.filter((d) => d < p.from).at(-1) || "";
	const methodRank = (r) => r.method === "visit" ? 2 : r.method === "phone" ? 1 : 0;
	const rank = (a, b) => Number(verifiedIds.has(b.id)) - Number(verifiedIds.has(a.id)) || methodRank(b) - methodRank(a) || b.date.localeCompare(a.date) || a.id.localeCompare(b.id);
	const primary = (d) => [...matching.get(d) || []].sort(rank)[0];
	const slots = [], used = /* @__PURE__ */ new Set(), gaps = [];
	function missingState(due) {
		const end = due > p.yEnd ? cutoff : p.end;
		return due > end ? "future" : due === end && (!ended || p.stop !== end) ? "dueToday" : "missing";
	}
	function savedState(r, deadline, boundary = false) {
		if (r.date > deadline) return "late";
		if (boundary) return "boundary";
		if (r.method === "unverified") return "methodPending";
		return (matching.get(r.date) || []).some((x) => verifiedIds.has(x.id)) ? "verified" : "recordPending";
	}
	const firstYear = fixed;
	for (const w of firstYear) {
		const picked = records.filter((r) => r.date >= w.from && r.date <= w.due && !used.has(r.date)).sort(rank)[0];
		const actual = picked?.date || "", state = picked ? savedState(picked, w.due) : missingState(w.due);
		if (actual) used.add(actual);
		if (state === "missing") gaps.push({
			due: w.due,
			actual: "",
			detail: w.earlyExit ? "提前離管，首次親訪仍須完成" : "固定第 " + w.cycleNumber + " 次服務窗口尚無合格紀錄"
		});
		slots.push({
			number: slots.length + 1,
			deadline: w.due,
			nominalDue: w.due,
			actual,
			dateFits: !!picked,
			required: true,
			state,
			methodPending: picked?.method === "unverified",
			boundaryUnknown: false,
			earlyExit: w.earlyExit,
			method: picked?.method,
			recordId: picked?.id,
			windowStart: w.from,
			cycleNumber: w.cycleNumber,
			phase: w.phase,
			visitRequired: w.visitRequired
		});
	}
	let boundaryUnknown = false, ongoingNext = "";
	addMonths(p.start, 12);
	const ongoingFrom = ongoingWindows.length ? maxDate(ongoingWindows[0].from, priorClaimed ? addDays(priorClaimed, 1) : "") : "";
	if (ongoingFrom && ongoingFrom <= horizon && slots.length < 12 && !slots.some((s) => s.deadline > p.yEnd)) {
		const before = dates.filter((d) => d < ongoingFrom).at(-1) || "", initial = ongoingInitialDeadline({
			...p,
			from: ongoingFrom
		}, before);
		if (initial.due < ongoingFrom || initial.boundaryUnknown) initial.due = ongoingWindows[0].due;
		let due = initial.due, after = before || addDays(ongoingFrom, -1);
		const laterDates = dates.filter((d) => d >= ongoingFrom && d <= cutoff), nominal = ongoingWindows.map((w) => w.due);
		boundaryUnknown = initial.boundaryUnknown;
		for (let i = 0; i < 12 && slots.length < 12 && (i < nominal.length || validDate(due) && (due <= horizon || after < p.yEnd)); i++) {
			const nominalDue = nominal[i] || due, deadline = due;
			if (p.stop && deadline > p.stop) break;
			const allowed = laterDates.filter((d) => d > after && !used.has(d) && (d <= p.end || deadline > p.yEnd && d <= deadline));
			const actual = allowed.filter((d) => d <= deadline).at(-1) || allowed[0] || "", r = primary(actual);
			const unknown = i === 0 && boundaryUnknown, dateFits = !!r && actual <= deadline && !unknown;
			let state;
			if (r) {
				used.add(actual);
				after = actual;
				state = savedState(r, deadline, unknown);
				due = addMonths(actual, 2);
			} else {
				state = missingState(deadline);
				after = maxDate(after, deadline);
				due = addMonths(deadline, 2);
			}
			if (state === "late" || state === "missing" || state === "countShort") gaps.push({
				due: deadline,
				actual,
				detail: state === "late" ? "超過前次實際服務後兩個月" : "滿一年後定期服務待補"
			});
			slots.push({
				number: slots.length + 1,
				deadline,
				nominalDue,
				actual,
				dateFits,
				required: true,
				state,
				methodPending: r?.method === "unverified",
				boundaryUnknown: unknown,
				method: r?.method,
				recordId: r?.id,
				phase: "ongoing"
			});
			if (deadline > p.yEnd || after >= p.yEnd) break;
		}
		let next = initial.due;
		for (const d of laterDates.filter((d) => d <= p.end)) {
			if (d > next && !gaps.some((g) => g.actual === d)) gaps.push({
				due: next,
				actual: d,
				detail: "超過前次實際服務後兩個月"
			});
			next = addMonths(d, 2);
		}
		ongoingNext = next && (!p.stop || next <= p.stop) ? next : "";
		if (ongoingNext && (ongoingNext < p.end || ongoingNext === p.end && ended && p.stop === p.end) && !gaps.some((g) => g.due === ongoingNext)) gaps.push({
			due: ongoingNext,
			actual: "",
			detail: "滿一年後定期服務待補"
		});
	}
	const required = slots.slice(), allGapDates = new Map(gaps.filter((g) => g.actual).map((g) => [g.actual, g.due]));
	for (const actual of inYear.filter((d) => !used.has(d))) {
		if (slots.length >= 12) break;
		const r = primary(actual), isLate = allGapDates.has(actual);
		slots.push({
			number: slots.length + 1,
			deadline: allGapDates.get(actual) || "",
			nominalDue: "",
			actual,
			dateFits: false,
			required: false,
			state: isLate ? "extraLate" : "extra",
			methodPending: r?.method === "unverified",
			boundaryUnknown: false,
			method: r?.method,
			recordId: r?.id
		});
	}
	const dueOf = (s) => s.deadline;
	const dueExpected = required.filter((s) => dueOf(s) <= (s.deadline > p.yEnd ? cutoff : p.end)).length;
	const nextDue = required.filter((s) => !s.actual).map(dueOf).sort()[0] || ongoingNext;
	const reference = nextDue > p.yEnd ? cutoff : p.end;
	let frequency = "正常";
	if (gaps.length) frequency = "逾期／缺紀錄";
	else if (boundaryUnknown) frequency = "前次紀錄待補";
	else if (nextDue === reference) frequency = "今日到期";
	else if (ended) frequency = "期間結束";
	else if (nextDue && nextDue >= reference && daysBetween(reference, nextDue) <= warningDays) frequency = "即將到期";
	else if (!inYear.length && dueExpected === 0) frequency = "尚未達期";
	const annualActualDates = uniqueDates([...inYear, ...required.map((s) => s.actual)]);
	return {
		slots,
		last: annualActualDates.at(-1) || prior,
		nextDue,
		expected: required.length,
		dueExpected,
		actualCount: annualActualDates.length,
		gaps,
		boundaryUnknown,
		frequency,
		inYear: annualActualDates,
		prior,
		firstDue: required[0]?.deadline || "",
		earlyExitFirstDue: earlyExitFirstDeadline(c, p),
		nominalDates: required.map((s) => s.nominalDue),
		timelyDates: required.filter((s) => s.dateFits).map((s) => s.actual)
	};
}
function phoneQuotasForYear(c, p, records, asOf) {
	if (!p.known || !requiresAssessment(c)) return [];
	const horizon = minDate(p.yEnd, p.stop), six = addMonths(p.start, 6), one = addMonths(p.start, 12), buckets = [];
	const halfDate = maxDate(p.from, addDays(six, 1));
	if (halfDate <= one && halfDate <= horizon) {
		const q = phoneQuotaAt(c, records, halfDate, "", asOf);
		if (q) buckets.push(q);
	}
	const laterDate = maxDate(p.from, addDays(one, 1));
	if (laterDate <= horizon && laterDate <= p.end) {
		const q = phoneQuotaAt(c, records, laterDate, "", asOf);
		if (q) buckets.push(q);
	}
	return buckets;
}
function evaluate(c, records, deliveries, settings, year, asOf, t = "worker") {
	const p = period(c, year, asOf, true), exempt = !requiresAssessment(c), cutoff = annualServiceCutoff(p, asOf);
	const rr = (exempt ? [] : records).filter((r) => r.caseId === c.id && !r.voidReason && recordIncludes(r, t));
	const inContract = rr.filter((r) => validDate(r.date) && validDate(p.start) && r.date >= p.start && r.date <= cutoff);
	inContract.filter((r) => r.date >= p.from && r.date <= p.end);
	const policy = servicePolicy(c, exempt ? [] : records, cutoff);
	const decision = (r) => policy.decisions.get(r.id)?.[t];
	const recorded = inContract.filter((r) => decision(r)?.counts);
	const eligible = recorded.filter((r) => decision(r)?.method !== "unverified" && recordComplete(r, t));
	const outside = rr.filter((r) => validDate(r.date) && (validDate(p.start) && r.date < p.start || p.stop && r.date > p.stop));
	const pv = exempt ? {
		windows: [],
		note: "身分免檢核"
	} : personalWindows(c, p, recorded, eligible, t);
	const deliveryDates = deliveries.filter((d) => d.caseId === c.id && d.audience === t && !d.voidReason && d.proof.trim() && d.topicIds.length && validDate(d.date)).map((d) => d.date);
	const blank = {
		last: "",
		nextDue: "",
		expected: 0,
		actualCount: 0,
		gaps: [],
		boundaryUnknown: false,
		frequency: exempt ? "免檢核" : "服務期間待確認",
		inYear: [],
		prior: ""
	};
	const previousEnd = `${year - 1}-12-31`, previous = p.known && !exempt && p.start < p.yStart && recorded.some((r) => r.date >= p.yStart && r.date <= addMonths(p.yStart, 3)) ? period(c, year - 1, previousEnd, true) : null;
	const priorClaimed = previous?.known ? buildServiceSchedule(c, previous, recorded, eligible, settings.warningDays, cutoff).slots.find((s) => s.required && s.deadline > previousEnd && s.actual >= p.yStart)?.actual || "" : "";
	const plan = p.known && !exempt ? buildServiceSchedule(c, p, recorded, eligible, settings.warningDays, asOf, priorClaimed) : emptySchedule(blank.frequency);
	const evidence = p.known && !exempt ? buildServiceSchedule(c, p, eligible, eligible, settings.warningDays, asOf, priorClaimed) : emptySchedule(blank.frequency), slots = plan.slots, requiredSlots = slots.filter((slot) => slot.required);
	minDate(p.yEnd, p.stop);
	const finalCross = requiredSlots.find((s) => s.deadline > p.yEnd);
	const belongsToAnnual = (date) => date >= p.from && date <= p.end && date !== priorClaimed && !belongsToPriorCycle(c, p, date) || !!finalCross && date > p.yEnd && date <= finalCross.deadline && date <= cutoff;
	const pendingRecords = inContract.filter((r) => belongsToAnnual(r.date) && !recordComplete(r, t));
	const effectiveCount = requiredSlots.filter((slot) => slot.state === "verified" && slot.dateFits).length, assessmentCount = requiredSlots.filter((slot) => !!slot.actual).length;
	const extras = Math.max(0, plan.actualCount - assessmentCount);
	const dueSlots = requiredSlots.filter((slot) => slot.deadline <= (slot.deadline > p.yEnd ? cutoff : p.end));
	const countShortfall = dueSlots.filter((slot) => !slot.actual).length, verifiedShortfall = dueSlots.filter((slot) => slot.state !== "verified" || !slot.dateFits).length;
	const info = p.known ? rolling(p.start, p.from, p.end, deliveryDates, 2, settings.warningDays, p.stop, asOf) : blank;
	const personalDue = pv.windows.filter((w) => !belongsToPriorCycle(c, p, w.due) && (w.due <= p.end || requiredSlots.some((s) => s.deadline === w.due && s.deadline > p.yEnd && s.deadline <= cutoff))), missingPersonal = personalDue.filter((w) => w.state === "missing");
	const halfPersonal = pv.windows.find((w) => w.phase === "secondHalf" && !belongsToPriorCycle(c, p, w.due));
	const gaps = [...plan.gaps];
	for (const w of missingPersonal) if (!gaps.some((g) => g.due === w.due && !g.actual)) gaps.push({
		due: w.due,
		actual: "",
		detail: w.label + "尚未完成"
	});
	const evidenceGaps = [...evidence.gaps];
	for (const w of personalDue.filter((w) => w.state !== "complete" && w.state !== "pending")) if (!evidenceGaps.some((g) => g.due === w.due && !g.actual)) evidenceGaps.push({
		due: w.due,
		actual: w.actual,
		detail: w.label + "紀錄未完整核對"
	});
	const provisionalCount = uniqueDates(recorded.filter((r) => plan.inYear.includes(r.date) && decision(r)?.method === "unverified").map((r) => r.date)).length;
	const excludedCodes = [
		"handover",
		"handoverReview",
		"firstPhone",
		"firstVisitPending",
		"phoneLimit",
		"duplicateDate",
		"methodConflict"
	];
	const ruleExclusions = rr.filter((r) => validDate(r.date) && belongsToAnnual(r.date) && !!decision(r) && excludedCodes.includes(decision(r).code)).map((r) => ({
		recordId: r.id,
		date: r.date,
		code: decision(r).code,
		text: decision(r).text,
		tone: decision(r).tone
	}));
	const ruleIssues = ruleExclusions.filter((x) => x.code !== "handover" && x.code !== "duplicateDate");
	const handoverCount = uniqueDates(ruleExclusions.filter((x) => x.code === "handover" || x.code === "handoverReview").map((x) => x.date)).length;
	const phoneCount = uniqueDates(recorded.filter((r) => plan.inYear.includes(r.date) && decision(r)?.method === "phone").map((r) => r.date)).length;
	const phoneQuotas = phoneQuotasForYear(c, p, records, finalCross ? minDate(cutoff, finalCross.deadline) : asOf), phoneUsed = !exempt && phoneQuotas.some((q) => q.used > 0);
	const slotDateIssues = {}, fixed = fixedServiceWindows(c, p);
	for (const r of rr.filter(checkableServiceDate)) {
		if (!validDate(r.date)) continue;
		const hint = r.matrixEntry?.year === year && r.matrixEntry.target === t && Number.isInteger(r.matrixEntry.slot) && r.matrixEntry.slot >= 1 && r.matrixEntry.slot <= 12 ? r.matrixEntry.slot : 0;
		const window = fixed.find((w) => r.date >= w.from && r.date <= w.due), fixedSlot = window && requiredSlots.find((s) => s.cycleNumber === window.cycleNumber);
		const crossSlot = requiredSlots.find((s) => s.deadline > p.yEnd && r.date > p.yEnd && r.date <= s.deadline);
		if (!hint && !fixedSlot && !crossSlot && (r.date < p.yStart || r.date > p.yEnd || r.date === priorClaimed || belongsToPriorCycle(c, p, r.date))) continue;
		let issue = dateExclusion(p, r, year, crossSlot ? cutoff : asOf, !!crossSlot);
		const d = decision(r);
		if (!issue && (d?.code === "firstPhone" || d?.code === "phoneLimit")) issue = {
			kind: "method",
			label: d.code === "firstPhone" ? "須親訪" : "電訪超次",
			text: d.text,
			tone: "red",
			due: fixedSlot?.deadline
		};
		if (!issue && hint && d?.code === "duplicateDate") issue = {
			kind: "duplicate",
			label: "同日重複",
			text: "同日已有定期服務，不重複計次",
			tone: "amber"
		};
		if (!issue) continue;
		const closest = requiredSlots.find((slot) => !slot.actual && r.date <= slot.deadline) || slots.find((slot) => slot.actual === r.date);
		const slot = (issue.kind === "method" ? fixedSlot?.number : void 0) || hint || fixedSlot?.number || closest?.number || Math.min(12, slots.length + 1);
		(slotDateIssues[slot] || (slotDateIssues[slot] = [])).push({
			...issue,
			recordId: r.id,
			date: r.date
		});
	}
	for (const group of Object.values(slotDateIssues)) group.sort((a, b) => a.date.localeCompare(b.date));
	const matrixDateIssues = Object.values(slotDateIssues).flat(), dateIssueCount = matrixDateIssues.filter((x) => x.tone === "red").length;
	let frequency = plan.frequency;
	if (halfPersonal?.state === "missing") frequency = "後半年缺親訪";
	else if (dateIssueCount) frequency = matrixDateIssues.some((i) => i.kind === "method") ? "方式不符／待核" : "日期不符／待核";
	else if (gaps.length) frequency = "逾期／缺紀錄";
	else if (frequency === "正常") frequency = ruleIssues.length ? "送工／電訪待核" : provisionalCount ? "日期符合／方式待核" : "正常";
	const halfQuota = phoneQuotas.find((q) => q.key === "secondHalf");
	const crossYearSlots = (halfQuota && halfQuota.used >= halfQuota.limit ? slots.map((slot) => slot.required && slot.phase === "secondHalf" && !slot.actual ? {
		...slot,
		visitRequired: true
	} : slot) : slots).map((slot) => slot.required && slot.deadline > p.yEnd ? {
		...slot,
		crossYear: true
	} : slot);
	return {
		...plan,
		slots: crossYearSlots,
		assessmentCount,
		extras,
		slotDateIssues,
		dateIssueCount,
		frequency,
		provisionalCount,
		period: p,
		eligibleCount: effectiveCount,
		evidenceFrequency: evidence.frequency,
		evidenceGaps,
		gaps,
		countEnough: countShortfall === 0,
		eligibleEnough: verifiedShortfall === 0 && personalDue.every((w) => w.state === "complete"),
		pendingRecords,
		records: inContract.filter((r) => belongsToAnnual(r.date)),
		outside,
		personal: pv,
		personalDue: personalDue.length,
		personalCount: personalDue.filter((w) => w.state === "complete").length,
		info,
		halfPersonal,
		ruleExclusions,
		ruleIssues,
		handoverCount,
		phoneCount,
		phoneQuotas,
		phoneUsed,
		firstVisitConfirmed: policy.firstByYear.get(String(year))?.[t] === "visit",
		countShortfall,
		verifiedShortfall
	};
}
//#endregion
//#region lib/visit-plan.ts
function candidates(c, e, day) {
	const s = c.source;
	if (!requiresAssessment(c) || !e.period.inScope || effectiveStatus(c, day).code !== "active") return [];
	return e.slots.flatMap((slot, i) => {
		const due = slot.deadline;
		if (!slot.required || slot.actual || slot.boundaryUnknown || !validDate(due) || due <= day || e.slotDateIssues[slot.number]?.length || e.period.stop && due > e.period.stop) return [];
		const last = e.slots[i - 1];
		const start = slot.windowStart || (last ? addDays(last.actual || last.deadline, 1) : e.period.start);
		const from = [
			addDays(due, -14),
			start,
			day
		].sort().at(-1);
		if (from > due) return [];
		return [{
			id: c.id,
			num: slot.number,
			due,
			from,
			key: s.employerCode || assignmentEmployerKey(s.employer),
			company: s.employer,
			team: dept(c),
			staff: s.bilingual?.trim() || "",
			name: caseName(c),
			visit: !!slot.visitRequired
		}];
	});
}
function rebuild(data, requests, year, target) {
	const day = today(), map = /* @__PURE__ */ new Map();
	for (const r of data.records) {
		if (!map.has(r.caseId)) map.set(r.caseId, []);
		map.get(r.caseId).push(r);
	}
	const requested = new Set(requests.map((x) => JSON.stringify([
		x.id,
		x.num,
		x.due,
		x.key,
		x.staff,
		x.team
	])));
	return data.cases.flatMap((c) => {
		if (!caseInRosterYear(c, year)) return [];
		return candidates(c, evaluate(c, map.get(c.id) || [], [], { warningDays: 14 }, year, day, target), day).filter((x) => requested.has(JSON.stringify([
			x.id,
			x.num,
			x.due,
			x.key,
			x.staff,
			x.team
		])));
	});
}
//#endregion
export { candidates, rebuild };
