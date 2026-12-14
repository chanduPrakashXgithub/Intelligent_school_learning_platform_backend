import { UnprocessableEntityError } from "../../core/errors/unprocessable-entity.error.js";

export function round2(value) {
    return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
}

function failQuestion(message, details = null) {
    throw new UnprocessableEntityError(message, "INVALID_QUESTION_DEFINITION", details);
}

function asNonEmptyArray(value) {
    return Array.isArray(value) && value.length > 0 ? value : null;
}

function optionIdSet(options) {
    const ids = new Set();
    for (const opt of options) {
        if (!opt || typeof opt !== "object" || typeof opt.id !== "string" || !opt.id.trim()) {
            return null;
        }
        ids.add(opt.id.trim());
    }
    return ids;
}

function validateObjectiveAnswerKey(subtype, promptData, answerConfig, evaluationConfig) {
    if (!answerConfig || typeof answerConfig !== "object") {
        failQuestion(`${subtype} questions require an answerConfig`);
    }

    switch (subtype) {
        case "MCQ": {
            const options = asNonEmptyArray(promptData?.options);
            if (!options || options.length < 2) {
                failQuestion("MCQ questions require at least 2 options in promptData.options");
            }
            const ids = optionIdSet(options);
            if (!ids || typeof answerConfig.correctOptionId !== "string" || !ids.has(answerConfig.correctOptionId)) {
                failQuestion("MCQ answerConfig.correctOptionId must match an option id in promptData.options");
            }
            return;
        }
        case "MULTI_SELECT": {
            const options = asNonEmptyArray(promptData?.options);
            if (!options || options.length < 2) {
                failQuestion("MULTI_SELECT questions require at least 2 options in promptData.options");
            }
            const ids = optionIdSet(options);
            const correctIds = asNonEmptyArray(answerConfig.correctOptionIds);
            if (!ids || !correctIds || !correctIds.every((id) => typeof id === "string" && ids.has(id))) {
                failQuestion("MULTI_SELECT answerConfig.correctOptionIds must be a non-empty array of valid option ids");
            }
            return;
        }
        case "TRUE_FALSE": {
            if (typeof answerConfig.correctAnswer !== "boolean") {
                failQuestion("TRUE_FALSE answerConfig.correctAnswer must be a boolean");
            }
            return;
        }
        case "NUMERICAL": {
            if (typeof answerConfig.expectedValue !== "number" || !Number.isFinite(answerConfig.expectedValue)) {
                failQuestion("NUMERICAL answerConfig.expectedValue must be a finite number");
            }
            if (
                answerConfig.tolerance !== undefined &&
                (typeof answerConfig.tolerance !== "number" || !Number.isFinite(answerConfig.tolerance) || answerConfig.tolerance < 0)
            ) {
                failQuestion("NUMERICAL answerConfig.tolerance must be >= 0");
            }
            return;
        }
        case "SHORT_ANSWER": {
            if (evaluationConfig?.mode === "AUTO_EXACT") {
                const accepted = asNonEmptyArray(answerConfig.acceptedAnswers);
                if (!accepted || !accepted.every((a) => typeof a === "string" && a.trim().length > 0)) {
                    failQuestion("AUTO_EXACT SHORT_ANSWER requires non-empty answerConfig.acceptedAnswers");
                }
            }
            return;
        }
        default:
            return;
    }
}

export function validateQuestionDefinition({
    questionType,
    promptData,
    answerConfig,
    evaluationConfig,
    marks,
    negativeMarks = 0
}) {
    if (!Number.isFinite(Number(marks)) || Number(marks) <= 0) {
        failQuestion("Question marks must be greater than 0");
    }
    if (!Number.isFinite(Number(negativeMarks)) || Number(negativeMarks) < 0 || Number(negativeMarks) > Number(marks)) {
        failQuestion("negativeMarks must be between 0 and question marks");
    }
    if (!promptData || typeof promptData !== "object") {
        failQuestion("promptData must be an object");
    }

    switch (questionType) {
        case "MCQ":
        case "MULTI_SELECT":
        case "TRUE_FALSE":
        case "NUMERICAL":
            validateObjectiveAnswerKey(questionType, promptData, answerConfig, evaluationConfig);
            break;

        case "FILL_BLANKS": {
            const evalMode = evaluationConfig?.mode ?? "AUTO";
            if (evalMode !== "MANUAL") {
                const blanks = asNonEmptyArray(answerConfig?.blanks);
                if (!blanks) {
                    const accepted = asNonEmptyArray(answerConfig?.acceptedAnswers);
                    if (!accepted) {
                        failQuestion("FILL_BLANKS AUTO questions require answerConfig.blanks or answerConfig.acceptedAnswers");
                    }
                } else {
                    for (const blank of blanks) {
                        if (!blank || typeof blank.blankId !== "string" || !asNonEmptyArray(blank.acceptedAnswers)) {
                            failQuestion("Each blank in answerConfig.blanks requires blankId and acceptedAnswers");
                        }
                    }
                }
            }
            break;
        }

        case "MATCHING": {
            const left = asNonEmptyArray(promptData.leftItems);
            const right = asNonEmptyArray(promptData.rightItems);
            if (!left || !right) {
                failQuestion("MATCHING questions require non-empty promptData.leftItems and promptData.rightItems");
            }
            const leftIds = optionIdSet(left);
            const rightIds = optionIdSet(right);
            const pairs = answerConfig?.pairs;
            if (!leftIds || !rightIds || !pairs || typeof pairs !== "object") {
                failQuestion("MATCHING questions require valid leftItems, rightItems, and answerConfig.pairs");
            }
            for (const leftId of leftIds) {
                if (typeof pairs[leftId] !== "string" || !rightIds.has(pairs[leftId])) {
                    failQuestion(`MATCHING answerConfig.pairs missing valid right item mapping for '${leftId}'`);
                }
            }
            break;
        }

        case "ORDERING": {
            const items = asNonEmptyArray(promptData.items);
            const itemIds = items ? optionIdSet(items) : null;
            const correctOrder = asNonEmptyArray(answerConfig?.correctOrder);
            if (!itemIds || !correctOrder || correctOrder.length !== itemIds.size || !correctOrder.every((id) => itemIds.has(id))) {
                failQuestion("ORDERING requires promptData.items and matching permutation answerConfig.correctOrder");
            }
            break;
        }

        case "SHORT_ANSWER":
            validateObjectiveAnswerKey("SHORT_ANSWER", promptData, answerConfig ?? {}, evaluationConfig);
            break;

        case "LONG_ANSWER":
            if (typeof promptData.questionText !== "string" && typeof promptData.prompt !== "string") {
                failQuestion("LONG_ANSWER requires promptData.questionText or promptData.prompt");
            }
            break;

        case "IMAGE_BASED":
        case "AUDIO_BASED": {
            const hasMediaRef = Boolean(promptData.mediaAssetId) || typeof promptData.mediaUrl === "string";
            if (!hasMediaRef && typeof promptData.questionText !== "string") {
                failQuestion(`${questionType} requires mediaAssetId, mediaUrl, or questionText in promptData`);
            }
            const subtype = answerConfig?.evaluationSubtype ?? evaluationConfig?.evaluationSubtype;
            if (subtype && ["MCQ", "MULTI_SELECT", "TRUE_FALSE", "NUMERICAL", "SHORT_ANSWER"].includes(subtype)) {
                validateObjectiveAnswerKey(subtype, promptData, answerConfig, evaluationConfig);
            }
            break;
        }

        case "INTERACTIVE": {
            if (typeof promptData.interactionType !== "string" || !promptData.interactionType.trim()) {
                failQuestion("INTERACTIVE questions require promptData.interactionType");
            }
            const evalMode = evaluationConfig?.mode ?? (answerConfig && Object.keys(answerConfig).length > 0 ? "AUTO" : "MANUAL");
            if (evalMode === "AUTO") {
                const hasKey =
                    answerConfig?.expectedMapping !== undefined ||
                    answerConfig?.expectedSelection !== undefined ||
                    answerConfig?.expectedOrder !== undefined ||
                    answerConfig?.expectedValue !== undefined;
                if (!hasKey) {
                    failQuestion("AUTO INTERACTIVE questions require expectedMapping, expectedSelection, expectedOrder, or expectedValue in answerConfig");
                }
            }
            break;
        }

        default:
            failQuestion(`Unsupported question type: ${questionType}`);
    }
}

export function isQuestionManualByDefault(questionType, evaluationConfig, answerConfig) {
    if (questionType === "LONG_ANSWER") {
        return true;
    }
    if (questionType === "SHORT_ANSWER") {
        return evaluationConfig?.mode !== "AUTO_EXACT";
    }
    if (questionType === "FILL_BLANKS") {
        return evaluationConfig?.mode === "MANUAL";
    }
    if (questionType === "IMAGE_BASED" || questionType === "AUDIO_BASED") {
        const subtype = answerConfig?.evaluationSubtype ?? evaluationConfig?.evaluationSubtype;
        if (subtype === "SHORT_ANSWER") {
            return evaluationConfig?.mode !== "AUTO_EXACT";
        }
        return !["MCQ", "MULTI_SELECT", "TRUE_FALSE", "NUMERICAL"].includes(subtype);
    }
    if (questionType === "INTERACTIVE") {
        if (evaluationConfig?.mode === "MANUAL") {
            return true;
        }
        return !(
            answerConfig?.expectedMapping !== undefined ||
            answerConfig?.expectedSelection !== undefined ||
            answerConfig?.expectedOrder !== undefined ||
            answerConfig?.expectedValue !== undefined
        );
    }
    return false;
}

export function hasNonEmptyStudentResponse(responseData) {
    if (responseData === null || responseData === undefined) {
        return false;
    }
    if (typeof responseData === "string") {
        return responseData.trim().length > 0;
    }
    if (Array.isArray(responseData)) {
        return responseData.length > 0;
    }
    if (typeof responseData === "object") {
        const keys = Object.keys(responseData);
        if (keys.length === 0) return false;
        return keys.some((k) => {
            const v = responseData[k];
            if (v === null || v === undefined) return false;
            if (typeof v === "string") return v.trim().length > 0;
            if (Array.isArray(v)) return v.length > 0;
            if (typeof v === "object") return Object.keys(v).length > 0;
            return true;
        });
    }
    return true;
}

function normalizeString(val, { caseSensitive = false, trimWhitespace = true } = {}) {
    let s = String(val ?? "");
    if (trimWhitespace) s = s.trim();
    if (!caseSensitive) s = s.toLowerCase();
    return s;
}

function evaluateObjectiveSubtype(subtype, { marks, negativeMarks, answerConfig, evaluationConfig, responseData }) {
    const neg = Number(negativeMarks) > 0 ? round2(-Number(negativeMarks)) : 0;

    switch (subtype) {
        case "MCQ": {
            const selected = responseData?.selectedOptionId ?? responseData?.optionId ?? (typeof responseData === "string" ? responseData : null);
            const isCorrect = selected === answerConfig.correctOptionId;
            return {
                marksAwarded: isCorrect ? round2(marks) : neg,
                isCorrect,
                details: { method: "MCQ" }
            };
        }
        case "MULTI_SELECT": {
            const rawSelected = Array.isArray(responseData?.selectedOptionIds)
                ? responseData.selectedOptionIds
                : Array.isArray(responseData)
                    ? responseData
                    : [];
            const selectedSet = new Set(rawSelected.map(String));
            const correctSet = new Set((answerConfig.correctOptionIds ?? []).map(String));

            if (evaluationConfig?.partialCredit) {
                let hits = 0;
                let wrong = 0;
                for (const id of selectedSet) {
                    if (correctSet.has(id)) hits += 1;
                    else wrong += 1;
                }
                const ratio = Math.max(0, (hits - wrong) / Math.max(1, correctSet.size));
                const awarded = round2(Number(marks) * ratio);
                return {
                    marksAwarded: awarded,
                    isCorrect: hits === correctSet.size && wrong === 0,
                    details: { method: "MULTI_SELECT_PARTIAL", hits, wrong, totalCorrect: correctSet.size }
                };
            }

            const isCorrect =
                selectedSet.size === correctSet.size &&
                [...correctSet].every((id) => selectedSet.has(id));
            return {
                marksAwarded: isCorrect ? round2(marks) : neg,
                isCorrect,
                details: { method: "MULTI_SELECT" }
            };
        }
        case "TRUE_FALSE": {
            const raw = responseData?.selectedAnswer ?? responseData?.answer ?? responseData;
            const parsed = typeof raw === "boolean"
                ? raw
                : raw === "true"
                    ? true
                    : raw === "false"
                        ? false
                        : null;
            const isCorrect = parsed !== null && parsed === answerConfig.correctAnswer;
            return {
                marksAwarded: isCorrect ? round2(marks) : neg,
                isCorrect,
                details: { method: "TRUE_FALSE" }
            };
        }
        case "NUMERICAL": {
            const rawVal = responseData?.numericValue ?? responseData?.value ?? responseData?.answer ?? responseData;
            const numVal = typeof rawVal === "number" ? rawVal : Number(rawVal);
            if (!Number.isFinite(numVal)) {
                return { marksAwarded: neg, isCorrect: false, details: { method: "NUMERICAL", invalidNumber: true } };
            }
            const expected = Number(answerConfig.expectedValue);
            const tolerance = Number(answerConfig.tolerance ?? 0);
            const isCorrect = Math.abs(numVal - expected) <= tolerance + 1e-9;
            return {
                marksAwarded: isCorrect ? round2(marks) : neg,
                isCorrect,
                details: { method: "NUMERICAL", diff: Math.abs(numVal - expected), tolerance }
            };
        }
        case "SHORT_ANSWER": {
            const text = responseData?.text ?? responseData?.answer ?? (typeof responseData === "string" ? responseData : "");
            const caseSensitive = Boolean(evaluationConfig?.caseSensitive);
            const normText = normalizeString(text, { caseSensitive, trimWhitespace: true });
            const accepted = (answerConfig.acceptedAnswers ?? []).map((a) => normalizeString(a, { caseSensitive, trimWhitespace: true }));
            const isCorrect = normText.length > 0 && accepted.includes(normText);
            return {
                marksAwarded: isCorrect ? round2(marks) : neg,
                isCorrect,
                details: { method: "SHORT_ANSWER_AUTO_EXACT" }
            };
        }
        default:
            return null;
    }
}

export function evaluateQuestionResponse({
    questionType,
    marks,
    negativeMarks = 0,
    answerConfig = {},
    evaluationConfig = {},
    responseData = null
}) {
    const manual = isQuestionManualByDefault(questionType, evaluationConfig, answerConfig);
    const isAnswered = hasNonEmptyStudentResponse(responseData);

    if (manual) {
        if (!isAnswered) {
            return {
                gradingMode: "MANUAL",
                isAnswered: false,
                marksAwarded: null,
                isCorrect: null,
                details: { method: "MANUAL_REQUIRED" }
            };
        }
        return {
            gradingMode: "MANUAL",
            isAnswered: true,
            marksAwarded: null,
            isCorrect: null,
            details: { method: "MANUAL_REQUIRED" }
        };
    }

    if (!isAnswered) {
        return {
            gradingMode: "AUTO",
            isAnswered: false,
            marksAwarded: 0,
            isCorrect: false,
            details: { method: "UNANSWERED" }
        };
    }

    const neg = Number(negativeMarks) > 0 ? round2(-Number(negativeMarks)) : 0;

    if (["MCQ", "MULTI_SELECT", "TRUE_FALSE", "NUMERICAL", "SHORT_ANSWER"].includes(questionType)) {
        const res = evaluateObjectiveSubtype(questionType, { marks, negativeMarks, answerConfig, evaluationConfig, responseData });
        return { gradingMode: "AUTO", isAnswered: true, ...res };
    }

    if (questionType === "IMAGE_BASED" || questionType === "AUDIO_BASED") {
        const subtype = answerConfig?.evaluationSubtype ?? evaluationConfig?.evaluationSubtype;
        const res = evaluateObjectiveSubtype(subtype, { marks, negativeMarks, answerConfig, evaluationConfig, responseData });
        return { gradingMode: "AUTO", isAnswered: true, ...res };
    }

    if (questionType === "FILL_BLANKS") {
        if (Array.isArray(answerConfig?.blanks) && answerConfig.blanks.length > 0) {
            const answersMap = responseData?.blanks ?? responseData?.answers ?? responseData ?? {};
            let correctCount = 0;
            for (const blank of answerConfig.blanks) {
                const given = Array.isArray(answersMap)
                    ? answersMap[answerConfig.blanks.indexOf(blank)]
                    : answersMap[blank.blankId];
                const opts = {
                    caseSensitive: Boolean(blank.caseSensitive ?? evaluationConfig?.caseSensitive),
                    trimWhitespace: blank.trimWhitespace ?? true
                };
                const normGiven = normalizeString(given ?? "", opts);
                const accepted = (blank.acceptedAnswers ?? []).map((a) => normalizeString(a, opts));
                if (normGiven.length > 0 && accepted.includes(normGiven)) {
                    correctCount += 1;
                }
            }
            const total = answerConfig.blanks.length;
            const isAllCorrect = correctCount === total;
            const awarded = evaluationConfig?.partialCredit
                ? round2((Number(marks) * correctCount) / total)
                : (isAllCorrect ? round2(marks) : neg);
            return {
                gradingMode: "AUTO",
                isAnswered: true,
                marksAwarded: awarded,
                isCorrect: isAllCorrect,
                details: { method: "FILL_BLANKS", correctCount, total }
            };
        }

        const given = responseData?.text ?? responseData?.answer ?? (typeof responseData === "string" ? responseData : "");
        const normGiven = normalizeString(given, { caseSensitive: Boolean(evaluationConfig?.caseSensitive) });
        const accepted = (answerConfig?.acceptedAnswers ?? []).map((a) => normalizeString(a, { caseSensitive: Boolean(evaluationConfig?.caseSensitive) }));
        const isCorrect = normGiven.length > 0 && accepted.includes(normGiven);
        return {
            gradingMode: "AUTO",
            isAnswered: true,
            marksAwarded: isCorrect ? round2(marks) : neg,
            isCorrect,
            details: { method: "FILL_BLANKS_SINGLE" }
        };
    }

    if (questionType === "MATCHING") {
        const expectedPairs = answerConfig?.pairs ?? {};
        const givenPairs = responseData?.pairs ?? responseData ?? {};
        const leftKeys = Object.keys(expectedPairs);
        let correctCount = 0;
        for (const key of leftKeys) {
            if (givenPairs[key] !== undefined && String(givenPairs[key]) === String(expectedPairs[key])) {
                correctCount += 1;
            }
        }
        const total = Math.max(1, leftKeys.length);
        const isAllCorrect = correctCount === leftKeys.length;
        const awarded = evaluationConfig?.partialCredit
            ? round2((Number(marks) * correctCount) / total)
            : (isAllCorrect ? round2(marks) : neg);
        return {
            gradingMode: "AUTO",
            isAnswered: true,
            marksAwarded: awarded,
            isCorrect: isAllCorrect,
            details: { method: "MATCHING", correctCount, total: leftKeys.length }
        };
    }

    if (questionType === "ORDERING") {
        const expectedOrder = (answerConfig?.correctOrder ?? []).map(String);
        const givenOrder = (Array.isArray(responseData?.orderedIds) ? responseData.orderedIds : Array.isArray(responseData) ? responseData : []).map(String);
        const isExact =
            expectedOrder.length === givenOrder.length &&
            expectedOrder.every((val, idx) => givenOrder[idx] === val);
        return {
            gradingMode: "AUTO",
            isAnswered: true,
            marksAwarded: isExact ? round2(marks) : neg,
            isCorrect: isExact,
            details: { method: "ORDERING" }
        };
    }

    if (questionType === "INTERACTIVE") {
        if (answerConfig?.expectedSelection !== undefined) {
            const given = responseData?.selection ?? responseData?.value;
            const isCorrect = JSON.stringify(given) === JSON.stringify(answerConfig.expectedSelection);
            return {
                gradingMode: "AUTO",
                isAnswered: true,
                marksAwarded: isCorrect ? round2(marks) : neg,
                isCorrect,
                details: { method: "INTERACTIVE_SELECTION" }
            };
        }
        if (answerConfig?.expectedOrder !== undefined) {
            const expectedOrder = (answerConfig.expectedOrder ?? []).map(String);
            const given = (responseData?.orderedIds ?? responseData?.order ?? []).map(String);
            const isCorrect = expectedOrder.length === given.length && expectedOrder.every((v, i) => given[i] === v);
            return {
                gradingMode: "AUTO",
                isAnswered: true,
                marksAwarded: isCorrect ? round2(marks) : neg,
                isCorrect,
                details: { method: "INTERACTIVE_ORDER" }
            };
        }
        if (answerConfig?.expectedMapping !== undefined) {
            const expectedMap = answerConfig.expectedMapping ?? {};
            const givenMap = responseData?.mapping ?? responseData ?? {};
            const keys = Object.keys(expectedMap);
            const allMatch = keys.every((k) => JSON.stringify(givenMap[k]) === JSON.stringify(expectedMap[k]));
            return {
                gradingMode: "AUTO",
                isAnswered: true,
                marksAwarded: allMatch ? round2(marks) : neg,
                isCorrect: allMatch,
                details: { method: "INTERACTIVE_MAPPING" }
            };
        }
        if (answerConfig?.expectedValue !== undefined) {
            const isCorrect = Number(responseData?.value ?? responseData) === Number(answerConfig.expectedValue);
            return {
                gradingMode: "AUTO",
                isAnswered: true,
                marksAwarded: isCorrect ? round2(marks) : neg,
                isCorrect,
                details: { method: "INTERACTIVE_VALUE" }
            };
        }
    }

    return {
        gradingMode: "MANUAL",
        isAnswered: true,
        marksAwarded: null,
        isCorrect: null,
        details: { method: "FALLBACK_MANUAL" }
    };
}

export function sanitizePromptForStudent(questionType, promptData, shuffleOptions = false) {
    if (!promptData || typeof promptData !== "object") {
        return {};
    }
    const clone = { ...promptData };
    // Never leak internal answer hints if accidentally attached to promptData
    delete clone.correctAnswer;
    delete clone.correctOptionId;
    delete clone.correctOptionIds;
    delete clone.answerKey;
    delete clone.acceptedAnswers;
    delete clone.expectedValue;
    delete clone.pairs;
    delete clone.correctOrder;
    delete clone.expectedMapping;
    delete clone.expectedSelection;
    delete clone.expectedOrder;

    if (Array.isArray(clone.blanks)) {
        clone.blanks = clone.blanks.map((blank) => {
            if (!blank || typeof blank !== "object") return blank;
            const b = { ...blank };
            delete b.expectedAnswer;
            delete b.acceptedAnswers;
            delete b.answerKey;
            return b;
        });
    }

    if (Array.isArray(clone.options)) {
        const sanitizedOpts = clone.options.map((opt) => {
            if (!opt || typeof opt !== "object") return opt;
            const o = { ...opt };
            delete o.isCorrect;
            delete o.correct;
            return o;
        });
        clone.options = shuffleOptions && (questionType === "MCQ" || questionType === "MULTI_SELECT")
            ? sanitizedOpts.sort((a, b) => String(a.id).localeCompare(String(b.id)))
            : sanitizedOpts;
    }
    return clone;
}
