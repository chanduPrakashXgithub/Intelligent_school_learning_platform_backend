const SENSITIVE_CONTENT_KEYS = [
    "teacherNotes",
    "teacherGuidance",
    "speakerNotes",
    "answerKey",
    "rubric",
    "correctAnswer",
    "correctAnswers",
    "correctOption",
    "correctOptionId",
    "correctOptionIds",
    "acceptedAnswers",
    "correctAnswerOrRules"
];

function stripSensitiveKeys(obj) {
    if (!obj || typeof obj !== "object") {
        return obj;
    }
    if (Array.isArray(obj)) {
        return obj.map(stripSensitiveKeys);
    }
    const clean = {};
    for (const [key, val] of Object.entries(obj)) {
        if (SENSITIVE_CONTENT_KEYS.includes(key)) {
            continue;
        }
        clean[key] = stripSensitiveKeys(val);
    }
    return clean;
}

export function collectStudentVisibleMediaIds(tree) {
    const ids = new Set();
    for (const stage of tree?.stages || []) {
        for (const block of stage.blocks || []) {
            if (block.visibility === "TEACHER") {
                continue;
            }
            for (const m of block.mediaRefs || []) {
                if (m.mediaAssetId) ids.add(String(m.mediaAssetId));
            }
            if (block.contentData?.mediaAssetId) {
                ids.add(String(block.contentData.mediaAssetId));
            }
            if (block.presentation) {
                for (const slide of block.presentation.slides || []) {
                    if (slide.isHidden) continue;
                    for (const el of slide.elements || []) {
                        for (const mid of el.mediaAssetIds || []) {
                            ids.add(String(mid));
                        }
                    }
                }
            }
        }
    }
    return [...ids];
}

export function sanitizePublishedLessonForStudent(tree, signedMediaMap = new Map()) {
    if (!tree || tree.versionStatus !== "PUBLISHED") {
        return null;
    }

    const resolveSigned = (mediaAssetId) => {
        if (!mediaAssetId) return null;
        return signedMediaMap.get(String(mediaAssetId)) ?? null;
    };

    const stages = (tree.stages || []).map((stage) => ({
        id: String(stage.id),
        publicId: stage.publicId,
        stageType: stage.stageType,
        title: stage.title,
        description: stage.description ?? null,
        sortOrder: Number(stage.sortOrder),
        estimatedDurationMinutes: Number(stage.estimatedDurationMinutes ?? 0),
        stageConfig: stripSensitiveKeys(stage.stageConfig ?? null),
        blocks: (stage.blocks || [])
            .filter((block) => block.visibility !== "TEACHER")
            .map((block) => {
                const safeContentData = stripSensitiveKeys(block.contentData ?? {});
                if (safeContentData?.mediaAssetId) {
                    const signed = resolveSigned(safeContentData.mediaAssetId);
                    if (signed?.downloadUrl) {
                        safeContentData.mediaDownloadUrl = signed.downloadUrl;
                    }
                }

                const safeMediaRefs = (block.mediaRefs || []).map((m) => {
                    const signed = resolveSigned(m.mediaAssetId);
                    return {
                        mediaAssetId: String(m.mediaAssetId),
                        mimeType: m.mimeType,
                        originalFilename: m.originalFilename,
                        downloadUrl: signed?.downloadUrl ?? null,
                        expiresInSeconds: signed?.expiresInSeconds ?? null
                    };
                });

                let safePresentation = null;
                if (block.presentation) {
                    safePresentation = {
                        id: String(block.presentation.id),
                        publicId: block.presentation.publicId,
                        title: block.presentation.title,
                        canvasWidth: Number(block.presentation.canvasWidth ?? 1280),
                        canvasHeight: Number(block.presentation.canvasHeight ?? 720),
                        themeConfig: stripSensitiveKeys(block.presentation.themeConfig ?? null),
                        slides: (block.presentation.slides || [])
                            .filter((slide) => !slide.isHidden)
                            .map((slide) => ({
                                id: String(slide.id),
                                publicId: slide.publicId,
                                slideNumber: Number(slide.slideNumber),
                                title: slide.title ?? null,
                                layout: slide.layout,
                                backgroundConfig: stripSensitiveKeys(slide.backgroundConfig ?? null),
                                transitionConfig: stripSensitiveKeys(slide.transitionConfig ?? null),
                                elements: (slide.elements || []).map((el) => ({
                                    id: String(el.id),
                                    publicId: el.publicId,
                                    elementType: el.elementType,
                                    x: Number(el.x ?? 0),
                                    y: Number(el.y ?? 0),
                                    width: Number(el.width ?? 200),
                                    height: Number(el.height ?? 100),
                                    rotation: Number(el.rotation ?? 0),
                                    layerOrder: Number(el.layerOrder ?? 1),
                                    elementData: stripSensitiveKeys(el.elementData ?? {}),
                                    styleConfig: stripSensitiveKeys(el.styleConfig ?? null),
                                    animationConfig: stripSensitiveKeys(el.animationConfig ?? null),
                                    mediaAssets: (el.mediaAssetIds || []).map((mid) => {
                                        const signed = resolveSigned(mid);
                                        return {
                                            mediaAssetId: String(mid),
                                            downloadUrl: signed?.downloadUrl ?? null,
                                            expiresInSeconds: signed?.expiresInSeconds ?? null
                                        };
                                    })
                                }))
                            }))
                    };
                }

                return {
                    id: String(block.id),
                    publicId: block.publicId,
                    blockType: block.blockType,
                    title: block.title,
                    visibility: block.visibility,
                    sortOrder: Number(block.sortOrder),
                    durationMinutes: Number(block.durationMinutes ?? 0),
                    contentData: safeContentData,
                    displayConfig: stripSensitiveKeys(block.displayConfig ?? null),
                    mediaRefs: safeMediaRefs,
                    resourceRefs: (block.resourceRefs || []).map((r) => ({
                        id: String(r.id),
                        contentItemId: String(r.contentItemId),
                        contentItemVersionId: String(r.contentItemVersionId),
                        usageType: r.usageType,
                        resourceTitle: r.resourceTitle,
                        versionNumber: Number(r.versionNumber),
                        displayConfig: stripSensitiveKeys(r.displayConfig ?? null)
                    })),
                    presentation: safePresentation
                };
            })
    }));

    return {
        publishedVersionId: String(tree.versionId),
        publicId: tree.publicId,
        lessonId: String(tree.lessonId),
        versionNumber: Number(tree.versionNumber),
        title: tree.title,
        description: tree.description ?? null,
        durationMinutes: Number(tree.durationMinutes ?? 0),
        publishedAt: tree.publishedAt ?? null,
        objectives: (tree.objectives || []).map((o) => ({
            id: String(o.id),
            curriculumObjectiveId: o.curriculumObjectiveId ? String(o.curriculumObjectiveId) : null,
            text: o.text,
            sourceType: o.sourceType
        })),
        topics: (tree.topics || []).map((t) => ({
            topicId: String(t.topicId),
            title: t.title,
            isPrimary: Boolean(t.isPrimary)
        })),
        stages
    };
}
