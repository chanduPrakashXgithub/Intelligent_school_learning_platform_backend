import { withTransaction } from "../../../core/database/transaction.js";
import { communicationRepository } from "../repositories/teacher-communication.repository.js";
import { notificationsService } from "../../notifications/notifications.service.js";
import { websocketGateway } from "../../../core/realtime/websocket-gateway.js";
import { buildPaginationMeta } from "../../../core/utils/date-timezone.js";
import { executeIdempotent } from "../../../core/utils/idempotency.js";
import { ConflictError } from "../../../core/errors/conflict.error.js";
import { ForbiddenError } from "../../../core/errors/forbidden.error.js";
import { NotFoundError } from "../../../core/errors/not-found.error.js";
import { UnprocessableEntityError } from "../../../core/errors/unprocessable-entity.error.js";
import { ValidationError } from "../../../core/errors/validation.error.js";

function sanitizePlainText(input) {
    if (typeof input !== "string") return "";
    return input
        .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, " ")
        .replace(/<style\b[^<]*(?:(?!<\/style>)<[^<]*)*<\/style>/gi, " ")
        .replace(/<[^>]+>/g, " ")
        .replace(/\r\n/g, "\n")
        .replace(/[ \t]+/g, " ")
        .trim();
}

export const createCommunicationService = ({
    repository = communicationRepository,
    notifications = notificationsService,
    wsGateway = websocketGateway
} = {}) => {
    const dispatchMessageNotificationsSafe = async ({
        schoolId,
        recipientUserIds,
        senderName,
        conversationId,
        messageId = null,
        title,
        previewText,
        sourceType = "COMMUNICATION_MESSAGE"
    }) => {
        if (!recipientUserIds || recipientUserIds.length === 0) return;

        try {
            await notifications.createAndDispatchNotification({
                schoolId,
                recipientUserIds: recipientUserIds.map(String),
                category: "COMMUNICATION",
                eventType: "NEW_MESSAGE",
                title,
                body: `${senderName}: ${previewText.slice(0, 120)}`,
                sourceType,
                sourceId: conversationId,
                actionPath: "/teacher/communication",
                sourceEventId: `comm_msg_${conversationId}_${messageId ?? Date.now()}`
            });
        } catch {
            // Notification failure never breaks committed message persistence
        }

        for (const uid of recipientUserIds) {
            try {
                wsGateway.broadcastToRoom(`school:${schoolId}:user:${uid}`, {
                    eventType: "COMMUNICATION.MESSAGE_CREATED",
                    payload: {
                        conversationId: String(conversationId),
                        messageId: messageId ? String(messageId) : null,
                        title,
                        senderName
                    }
                });
            } catch {
                // Best-effort WS push
            }
        }
    };

    const validateAndLoadAttachments = async ({ schoolId, userId, mediaAssetIds, connection }) => {
        if (!mediaAssetIds || mediaAssetIds.length === 0) return [];
        const unique = [...new Set(mediaAssetIds.map(String))];
        const assets = await repository.verifyUserOwnedReadyMedia(schoolId, userId, unique, connection);
        const map = new Map(assets.map((a) => [a.id, a]));
        for (const id of unique) {
            const asset = map.get(id);
            if (!asset || asset.processingStatus === "DELETED") {
                throw new UnprocessableEntityError("One or more attachment media assets do not exist in this school", "INVALID_ATTACHMENT_MEDIA");
            }
            if (asset.uploadedBy !== String(userId)) {
                throw new ForbiddenError("You can only attach your own uploaded media assets", "ATTACHMENT_OWNERSHIP_REQUIRED");
            }
            if (asset.processingStatus !== "READY" || asset.scanStatus !== "CLEAN") {
                throw new UnprocessableEntityError("Attachment media must finish processing and pass safety checks before sending", "ATTACHMENT_MEDIA_NOT_READY");
            }
        }
        return unique.map((id) => map.get(id));
    };

    return {
        async getOverview({ schoolId, userId, teacherId }) {
            const [unreadNotifs, unackAnnouncements, msgOverview] = await Promise.all([
                notifications.getUnreadCountForDashboard(schoolId, userId),
                notifications.countUnacknowledgedAnnouncements(schoolId, teacherId),
                repository.getMessagingOverviewCounts({ schoolId, userId })
            ]);
            return {
                unreadNotifications: Number(unreadNotifs?.unreadCount ?? 0),
                unacknowledgedAnnouncements: Number(unackAnnouncements ?? 0),
                activeConversations: msgOverview.activeConversations,
                unreadMessages: msgOverview.unreadMessages
            };
        },

        async listRecipients({ schoolId, teacherId, recipientType, query }) {
            const offset = (query.page - 1) * query.limit;
            const filters = { sectionId: query.sectionId, search: query.search };
            let result;
            if (recipientType === "students") {
                result = await repository.listEligibleStudentRecipients({ schoolId, teacherId, filters, offset, limit: query.limit });
            } else if (recipientType === "sections") {
                result = await repository.listEligibleSectionRecipients({ schoolId, teacherId, filters, offset, limit: query.limit });
            } else {
                result = await repository.listEligibleGuardianRecipients({ schoolId, teacherId, filters, offset, limit: query.limit });
            }
            return {
                items: result.rows,
                pagination: buildPaginationMeta(query.page, query.limit, result.total)
            };
        },

        async listConversations({ schoolId, userId, query }) {
            const offset = (query.page - 1) * query.limit;
            const { rows, total } = await repository.listConversations({
                schoolId,
                userId,
                filters: query,
                offset,
                limit: query.limit
            });
            return {
                items: rows,
                pagination: buildPaginationMeta(query.page, query.limit, total)
            };
        },

        async createConversation({ schoolId, userId, teacherId, payload, idempotencyKey = null }) {
            if (payload.conversationType === "GUARDIAN") {
                throw new ForbiddenError(
                    "Guardian in-app direct threads require provisioned guardian user accounts",
                    "GUARDIAN_MESSAGING_UNAVAILABLE"
                );
            }
            if (String(payload.recipientUserId) === String(userId)) {
                throw new ValidationError("Cannot start a direct conversation with yourself");
            }

            const cleanTitle = payload.title ? sanitizePlainText(payload.title) : null;
            const cleanBody = payload.initialMessage ? sanitizePlainText(payload.initialMessage) : null;
            if (payload.initialMessage !== undefined && !cleanBody) {
                throw new ValidationError("Initial message body cannot be empty after HTML sanitization");
            }

            const op = await executeIdempotent({
                schoolId,
                userId,
                endpointKey: "POST:/teacher/conversations",
                idempotencyKey,
                requestPayload: payload,
                handler: async () => {
                    const txRes = await withTransaction(async (connection) => {
                        const teacher = await repository.findUserInSchool(schoolId, userId, connection);
                        const recipient = await repository.findUserInSchool(schoolId, payload.recipientUserId, connection);
                        if (!recipient || !recipient.isActive) {
                            throw new ForbiddenError("Recipient is not an active member of your school", "RECIPIENT_NOT_AUTHORIZED");
                        }
                        if (recipient.role !== "STUDENT") {
                            throw new ForbiddenError("Teachers may only initiate student direct threads with enrolled students", "RECIPIENT_NOT_AUTHORIZED");
                        }

                        const eligible = await repository.findSharedActiveSectionForStudent(
                            schoolId,
                            teacherId,
                            payload.recipientUserId,
                            payload.sectionId ?? null,
                            connection
                        );
                        if (!eligible) {
                            throw new ForbiddenError(
                                "You can only message actively enrolled students in your assigned sections",
                                "RECIPIENT_NOT_AUTHORIZED"
                            );
                        }

                        const assets = await validateAndLoadAttachments({
                            schoolId,
                            userId,
                            mediaAssetIds: payload.attachmentMediaAssetIds,
                            connection
                        });
                        if (assets.length > 0 && !cleanBody) {
                            throw new ValidationError("initialMessage is required when sending initial attachments");
                        }

                        let conv = await repository.findExistingDirectConversation(
                            { schoolId, userA: userId, userB: payload.recipientUserId },
                            connection
                        );
                        let createdNew = false;
                        if (!conv) {
                            conv = await repository.createConversation({
                                schoolId,
                                conversationType: "DIRECT",
                                title: cleanTitle || `${eligible.studentName} (${eligible.className} - ${eligible.sectionName})`,
                                sectionId: eligible.sectionId,
                                createdByUserId: userId
                            }, connection);
                            await repository.upsertParticipant({ schoolId, conversationId: conv.id, userId, participantRole: "TEACHER" }, connection);
                            await repository.upsertParticipant({ schoolId, conversationId: conv.id, userId: payload.recipientUserId, participantRole: "STUDENT" }, connection);
                            createdNew = true;
                        }

                        let firstMessage = null;
                        if (cleanBody) {
                            firstMessage = await repository.insertMessage({
                                schoolId,
                                conversationId: conv.id,
                                senderUserId: userId,
                                messageType: assets.length > 0 ? "ATTACHMENT" : "TEXT",
                                body: cleanBody
                            }, connection);
                            if (assets.length > 0) {
                                await repository.insertMessageAttachments({ schoolId, messageId: firstMessage.id, assets }, connection);
                            }
                            await repository.upsertReadState({
                                schoolId,
                                conversationId: conv.id,
                                userId,
                                lastReadMessageId: firstMessage.id
                            }, connection);
                        }

                        await repository.appendAuditLog({
                            schoolId,
                            actorUserId: userId,
                            action: createdNew ? "CONVERSATION_CREATED" : "CONVERSATION_REUSED",
                            entityType: "CONVERSATION",
                            entityId: conv.id,
                            metadata: { recipientUserId: String(payload.recipientUserId), sectionId: String(eligible.sectionId) }
                        }, connection);

                        return {
                            statusCode: createdNew ? 201 : 200,
                            conversationId: conv.id,
                            publicId: conv.publicId,
                            createdNew,
                            senderName: teacher?.name || "Teacher",
                            firstMessage
                        };
                    });

                    if (txRes.firstMessage) {
                        await dispatchMessageNotificationsSafe({
                            schoolId,
                            recipientUserIds: [String(payload.recipientUserId)],
                            senderName: txRes.senderName,
                            conversationId: txRes.conversationId,
                            messageId: txRes.firstMessage.id,
                            title: "New message from teacher",
                            previewText: cleanBody
                        });
                    }

                    const details = await this.getConversationDetails({
                        schoolId,
                        userId,
                        conversationId: txRes.conversationId
                    });

                    return {
                        statusCode: txRes.statusCode,
                        body: {
                            ...details,
                            created: txRes.createdNew,
                            initialMessageId: txRes.firstMessage ? txRes.firstMessage.id : null
                        }
                    };
                }
            });

            return op;
        },

        async getConversationDetails({ schoolId, userId, conversationId }) {
            const conv = await repository.verifyParticipantMembership({ schoolId, conversationId, userId });
            if (!conv) {
                throw new NotFoundError("Conversation not found");
            }
            const [participants, unreadCount] = await Promise.all([
                repository.listConversationParticipants({ schoolId, conversationId }),
                repository.countUnreadMessagesInConversation({ schoolId, conversationId, userId })
            ]);
            return {
                conversationId: String(conv.id),
                publicId: conv.publicId,
                conversationType: conv.conversationType,
                status: conv.status,
                title: conv.title ?? null,
                sectionId: conv.sectionId ? String(conv.sectionId) : null,
                sectionName: conv.sectionName ?? null,
                className: conv.className ?? null,
                isMuted: Boolean(conv.isMuted),
                isArchived: Boolean(conv.isArchived),
                unreadCount,
                lastMessageId: conv.lastMessageId ? String(conv.lastMessageId) : null,
                lastMessageAt: conv.lastMessageAt ? new Date(conv.lastMessageAt).toISOString() : null,
                participants,
                createdAt: conv.createdAt ? new Date(conv.createdAt).toISOString() : null
            };
        },

        async updateConversation({ schoolId, userId, conversationId, payload }) {
            await withTransaction(async (connection) => {
                const conv = await repository.verifyParticipantMembership({ schoolId, conversationId, userId }, connection);
                if (!conv) {
                    throw new NotFoundError("Conversation not found");
                }
                if (payload.isMuted !== undefined || payload.isArchived !== undefined) {
                    await repository.updateParticipantFlags({
                        schoolId,
                        conversationId,
                        userId,
                        isMuted: payload.isMuted,
                        isArchived: payload.isArchived
                    }, connection);
                }
                if (payload.status !== undefined) {
                    if (String(conv.createdByUserId) !== String(userId)) {
                        throw new ForbiddenError("Only the conversation creator can change conversation status", "NOT_CONVERSATION_OWNER");
                    }
                    if (conv.status === "RESTRICTED" || conv.status === "CLOSED") {
                        throw new ConflictError("Restricted or closed conversations cannot be reopened by participants", null, "CONVERSATION_STATUS_LOCKED");
                    }
                    await repository.updateConversationStatus({ schoolId, conversationId, status: payload.status }, connection);
                }
                await repository.appendAuditLog({
                    schoolId,
                    actorUserId: userId,
                    action: "CONVERSATION_UPDATED",
                    entityType: "CONVERSATION",
                    entityId: conversationId,
                    metadata: payload
                }, connection);
            });

            return this.getConversationDetails({ schoolId, userId, conversationId });
        },

        async listMessages({ schoolId, userId, conversationId, query }) {
            const conv = await repository.verifyParticipantMembership({ schoolId, conversationId, userId });
            if (!conv) {
                throw new NotFoundError("Conversation not found");
            }
            const offset = query.beforeId ? 0 : (query.page - 1) * query.limit;
            const { rows, total } = await repository.listMessages({
                schoolId,
                conversationId,
                beforeId: query.beforeId ?? null,
                offset,
                limit: query.limit
            });
            return {
                conversationId: String(conversationId),
                items: rows,
                pagination: buildPaginationMeta(query.page, query.limit, total)
            };
        },

        async sendMessage({ schoolId, userId, conversationId, payload, idempotencyKey = null }) {
            const cleanBody = sanitizePlainText(payload.body);
            if (!cleanBody) {
                throw new ValidationError("Message body cannot be empty after HTML sanitization");
            }

            return executeIdempotent({
                schoolId,
                userId,
                endpointKey: `POST:/teacher/conversations/${conversationId}/messages`,
                idempotencyKey,
                requestPayload: payload,
                handler: async () => {
                    const txRes = await withTransaction(async (connection) => {
                        const conv = await repository.verifyParticipantMembership({ schoolId, conversationId, userId }, connection);
                        if (!conv) {
                            throw new NotFoundError("Conversation not found");
                        }
                        if (conv.status !== "ACTIVE") {
                            throw new ConflictError("Cannot send messages in a non-active conversation", null, "CONVERSATION_NOT_ACTIVE");
                        }

                        if (payload.replyToMessageId) {
                            const parentMsg = await repository.findMessageInConversation({
                                schoolId,
                                conversationId,
                                messageId: payload.replyToMessageId
                            }, connection);
                            if (!parentMsg || parentMsg.status !== "ACTIVE") {
                                throw new UnprocessableEntityError("replyToMessageId does not belong to this conversation", "INVALID_REPLY_TARGET");
                            }
                        }

                        const assets = await validateAndLoadAttachments({
                            schoolId,
                            userId,
                            mediaAssetIds: payload.attachmentMediaAssetIds,
                            connection
                        });

                        const sender = await repository.findUserInSchool(schoolId, userId, connection);
                        const messageType = assets.length > 0 ? "ATTACHMENT" : payload.messageType;
                        const msg = await repository.insertMessage({
                            schoolId,
                            conversationId,
                            senderUserId: userId,
                            messageType,
                            body: cleanBody,
                            replyToMessageId: payload.replyToMessageId ?? null
                        }, connection);

                        if (assets.length > 0) {
                            await repository.insertMessageAttachments({ schoolId, messageId: msg.id, assets }, connection);
                        }

                        await repository.upsertReadState({
                            schoolId,
                            conversationId,
                            userId,
                            lastReadMessageId: msg.id
                        }, connection);

                        const participants = await repository.listConversationParticipants({ schoolId, conversationId }, connection);
                        await repository.appendAuditLog({
                            schoolId,
                            actorUserId: userId,
                            action: "MESSAGE_SENT",
                            entityType: "MESSAGE",
                            entityId: msg.id,
                            metadata: { conversationId: String(conversationId), attachmentCount: assets.length }
                        }, connection);

                        return {
                            messageId: msg.id,
                            publicId: msg.publicId,
                            messageType,
                            senderName: sender?.name || "Teacher",
                            attachments: assets.map((a) => ({
                                mediaAssetId: a.id,
                                displayName: a.originalFilename,
                                mimeType: a.mimeType,
                                fileSizeBytes: a.byteSize
                            })),
                            otherParticipantIds: participants
                                .filter((p) => p.userId !== String(userId))
                                .map((p) => p.userId)
                        };
                    });

                    await dispatchMessageNotificationsSafe({
                        schoolId,
                        recipientUserIds: txRes.otherParticipantIds,
                        senderName: txRes.senderName,
                        conversationId,
                        messageId: txRes.messageId,
                        title: "New message",
                        previewText: cleanBody
                    });

                    return {
                        statusCode: 201,
                        body: {
                            messageId: txRes.messageId,
                            publicId: txRes.publicId,
                            conversationId: String(conversationId),
                            senderUserId: String(userId),
                            senderName: txRes.senderName,
                            messageType: txRes.messageType,
                            body: cleanBody,
                            replyToMessageId: payload.replyToMessageId ? String(payload.replyToMessageId) : null,
                            attachments: txRes.attachments,
                            status: "ACTIVE"
                        }
                    };
                }
            });
        },

        async markConversationRead({ schoolId, userId, conversationId, payload }) {
            return withTransaction(async (connection) => {
                const conv = await repository.verifyParticipantMembership({ schoolId, conversationId, userId }, connection);
                if (!conv) {
                    throw new NotFoundError("Conversation not found");
                }
                let targetMessageId = payload.lastReadMessageId ?? conv.lastMessageId ?? null;
                if (payload.lastReadMessageId) {
                    const msg = await repository.findMessageInConversation({
                        schoolId,
                        conversationId,
                        messageId: payload.lastReadMessageId
                    }, connection);
                    if (!msg) {
                        throw new UnprocessableEntityError("lastReadMessageId does not exist in this conversation", "INVALID_MESSAGE_CHECKPOINT");
                    }
                    targetMessageId = msg.id;
                }
                await repository.upsertReadState({
                    schoolId,
                    conversationId,
                    userId,
                    lastReadMessageId: targetMessageId
                }, connection);
                const unreadCount = await repository.countUnreadMessagesInConversation({ schoolId, conversationId, userId }, connection);
                return {
                    conversationId: String(conversationId),
                    lastReadMessageId: targetMessageId ? String(targetMessageId) : null,
                    unreadCount
                };
            });
        },

        async createClassMessage({ schoolId, userId, teacherId, payload, idempotencyKey = null }) {
            const cleanBody = sanitizePlainText(payload.body);
            const cleanTitle = payload.title ? sanitizePlainText(payload.title) : null;
            if (!cleanBody) {
                throw new ValidationError("Class message body cannot be empty after HTML sanitization");
            }

            return executeIdempotent({
                schoolId,
                userId,
                endpointKey: "POST:/teacher/class-messages",
                idempotencyKey,
                requestPayload: payload,
                handler: async () => {
                    const txRes = await withTransaction(async (connection) => {
                        const assignment = await repository.isTeacherAssignedToSection(schoolId, teacherId, payload.sectionId, null, connection);
                        if (!assignment) {
                            throw new ForbiddenError(
                                "You are not actively assigned to teach this class section",
                                "SECTION_ASSIGNMENT_REQUIRED"
                            );
                        }

                        const students = await repository.listActiveEnrolledStudentsInSection(schoolId, payload.sectionId, connection);
                        const assets = await validateAndLoadAttachments({
                            schoolId,
                            userId,
                            mediaAssetIds: payload.attachmentMediaAssetIds,
                            connection
                        });

                        let conv = await repository.findClassGroupConversation({ schoolId, sectionId: payload.sectionId, teacherId }, connection);
                        let createdConv = false;
                        if (!conv) {
                            conv = await repository.createConversation({
                                schoolId,
                                conversationType: "CLASS_GROUP",
                                title: cleanTitle || `${assignment.className} - ${assignment.sectionName}`,
                                sectionId: payload.sectionId,
                                createdByUserId: userId
                            }, connection);
                            await repository.upsertParticipant({ schoolId, conversationId: conv.id, userId, participantRole: "TEACHER" }, connection);
                            createdConv = true;
                        }
                        for (const st of students) {
                            await repository.upsertParticipant({
                                schoolId,
                                conversationId: conv.id,
                                userId: st.studentId,
                                participantRole: "STUDENT"
                            }, connection);
                        }
                        await repository.deactivateRemovedClassParticipants({
                            schoolId,
                            conversationId: conv.id,
                            activeStudentIds: students.map((st) => st.studentId)
                        }, connection);

                        const sender = await repository.findUserInSchool(schoolId, userId, connection);
                        const messageType = assets.length > 0 ? "ATTACHMENT" : "ANNOUNCEMENT_REFERENCE";
                        const msg = await repository.insertMessage({
                            schoolId,
                            conversationId: conv.id,
                            senderUserId: userId,
                            messageType,
                            body: cleanBody
                        }, connection);

                        if (assets.length > 0) {
                            await repository.insertMessageAttachments({ schoolId, messageId: msg.id, assets }, connection);
                        }

                        await repository.upsertReadState({
                            schoolId,
                            conversationId: conv.id,
                            userId,
                            lastReadMessageId: msg.id
                        }, connection);

                        await repository.appendAuditLog({
                            schoolId,
                            actorUserId: userId,
                            action: "CLASS_MESSAGE_BROADCAST",
                            entityType: "MESSAGE",
                            entityId: msg.id,
                            metadata: {
                                sectionId: String(payload.sectionId),
                                conversationId: conv.id,
                                recipientCount: students.length
                            }
                        }, connection);

                        return {
                            conversationId: conv.id,
                            createdConversation: createdConv,
                            messageId: msg.id,
                            publicId: msg.publicId,
                            sectionLabel: `${assignment.className} - ${assignment.sectionName}`,
                            senderName: sender?.name || "Teacher",
                            studentIds: students.map((s) => String(s.studentId))
                        };
                    });

                    await dispatchMessageNotificationsSafe({
                        schoolId,
                        recipientUserIds: txRes.studentIds,
                        senderName: txRes.senderName,
                        conversationId: txRes.conversationId,
                        messageId: txRes.messageId,
                        title: cleanTitle || `Class update: ${txRes.sectionLabel}`,
                        previewText: cleanBody,
                        sourceType: "CLASS_MESSAGE"
                    });

                    return {
                        statusCode: 201,
                        body: {
                            conversationId: txRes.conversationId,
                            messageId: txRes.messageId,
                            publicId: txRes.publicId,
                            sectionId: String(payload.sectionId),
                            recipientCount: txRes.studentIds.length,
                            body: cleanBody
                        }
                    };
                }
            });
        },

        async reportMessage({ schoolId, userId, messageId, payload }) {
            const cleanExplanation = payload.explanation ? sanitizePlainText(payload.explanation) : null;
            return withTransaction(async (connection) => {
                const msg = await repository.findMessageByIdForParticipant({ schoolId, userId, messageId }, connection);
                if (!msg) {
                    throw new NotFoundError("Message not found");
                }
                const reportId = await repository.insertMessageReport({
                    schoolId,
                    messageId,
                    reportedByUserId: userId,
                    reasonCode: payload.reasonCode,
                    explanation: cleanExplanation
                }, connection);
                await repository.appendAuditLog({
                    schoolId,
                    actorUserId: userId,
                    action: "MESSAGE_REPORTED",
                    entityType: "MESSAGE_REPORT",
                    entityId: reportId,
                    metadata: { messageId: String(messageId), reasonCode: payload.reasonCode }
                }, connection);
                return {
                    reportId,
                    messageId: String(messageId),
                    reasonCode: payload.reasonCode,
                    status: "OPEN"
                };
            });
        }
    };
};

export const communicationService = createCommunicationService();
