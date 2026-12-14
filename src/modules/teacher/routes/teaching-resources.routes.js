import { Router } from "express";

import { authenticate } from "../../../middlewares/authenticate.middleware.js";
import { tenantContext } from "../../../middlewares/tenant-context.middleware.js";
import { authorizeRole } from "../../../middlewares/authorize.middleware.js";
import { validate } from "../../../middlewares/validate.middleware.js";
import { USER_ROLES } from "../../../config/constants.js";

import {
    listResourcesSchema,
    listMyResourcesSchema,
    contentItemParamSchema,
    contentItemVersionParamSchema,
    createMyResourceSchema,
    updateResourceMetadataSchema,
    collectionCreateSchema,
    collectionUpdateSchema,
    collectionIdParamSchema,
    collectionAddItemSchema,
    collectionItemDeleteSchema,
    favoriteCreateSchema,
    attachResourceRefSchema,
    reviewActionSchema
} from "../validators/teaching-resources.validator.js";

import { resourcesController, createResourcesController } from "../controllers/teaching-resources.controller.js";

export function createTeachingResourcesRouter(controller = resourcesController, middlewareOverrides = {}) {
    const router = Router();
    const auth = middlewareOverrides.authenticate ?? authenticate;
    const tenant = middlewareOverrides.tenantContext ?? tenantContext;
    const authorizeTeacher = middlewareOverrides.authorizeTeacher ?? authorizeRole(USER_ROLES.TEACHER);
    const authorizeReviewer = middlewareOverrides.authorizeReviewer ?? authorizeRole(USER_ROLES.CONTENT_ADMIN, USER_ROLES.ADMIN);

    const guard = [auth, tenant, authorizeTeacher];
    const reviewerGuard = [auth, tenant, authorizeReviewer];

    router.get("/teacher/resources", ...guard, validate(listResourcesSchema), controller.listResources);
    router.get("/teacher/resources/:contentItemId", ...guard, validate(contentItemParamSchema), controller.getResourceDetails);
    router.get("/teacher/resources/:contentItemId/versions", ...guard, validate(contentItemParamSchema), controller.listVersions);
    router.get("/teacher/resources/:contentItemId/versions/:versionId", ...guard, validate(contentItemVersionParamSchema), controller.getVersion);
    router.post("/teacher/resources/:contentItemId/versions/:versionId/preview", ...guard, validate(contentItemVersionParamSchema), controller.previewVersion);

    router.get("/teacher/my-resources", ...guard, validate(listMyResourcesSchema), controller.listMyResources);
    router.post("/teacher/my-resources", ...guard, validate(createMyResourceSchema), controller.createMyResource);
    router.patch("/teacher/resources/:contentItemId/metadata", ...guard, validate(updateResourceMetadataSchema), controller.updateMetadata);
    router.post("/teacher/resources/:contentItemId/archive", ...guard, validate(contentItemParamSchema), controller.archiveResource);
    router.post("/teacher/resources/:contentItemId/submit-for-review", ...guard, validate(contentItemParamSchema), controller.submitForReview);

    router.get("/teacher/resource-collections", ...guard, controller.listCollections);
    router.post("/teacher/resource-collections", ...guard, validate(collectionCreateSchema), controller.createCollection);
    router.patch("/teacher/resource-collections/:collectionId", ...guard, validate(collectionUpdateSchema), controller.updateCollection);
    router.delete("/teacher/resource-collections/:collectionId", ...guard, validate(collectionIdParamSchema), controller.deleteCollection);
    router.post("/teacher/resource-collections/:collectionId/items", ...guard, validate(collectionAddItemSchema), controller.addCollectionItem);
    router.delete("/teacher/resource-collections/:collectionId/items/:itemId", ...guard, validate(collectionItemDeleteSchema), controller.removeCollectionItem);

    router.get("/teacher/resource-favorites", ...guard, controller.listFavorites);
    router.post("/teacher/resource-favorites", ...guard, validate(favoriteCreateSchema), controller.addFavorite);
    router.delete("/teacher/resource-favorites/:contentItemId", ...guard, validate(contentItemParamSchema), controller.removeFavorite);

    router.post("/teacher/lessons/:lessonId/draft/resource-references", ...guard, validate(attachResourceRefSchema), controller.attachResourceReference);

    router.post("/admin/resource-reviews/:reviewRequestId/approve", ...reviewerGuard, validate(reviewActionSchema), controller.approveReview);
    router.post("/admin/resource-reviews/:reviewRequestId/reject", ...reviewerGuard, validate(reviewActionSchema), controller.rejectReview);

    return router;
}

export { createResourcesController };
export default createTeachingResourcesRouter();
