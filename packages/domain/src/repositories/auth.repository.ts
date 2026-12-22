import type { WorkspaceRole } from '@retake/contracts';
import { createId } from '../ids/id-generator';
import { MembershipModel, type MembershipDoc } from '../models/membership.model';
import { SessionModel, type SessionDoc } from '../models/session.model';
import { UserModel, type UserDoc } from '../models/user.model';
import { WorkspaceModel, type WorkspaceDoc } from '../models/workspace.model';

export class AuthRepository {
  async findOrCreateUser(input: {
    identitySubject: string;
    displayName: string;
    email?: string | null;
    isDevUser: boolean;
  }): Promise<UserDoc> {
    const existing = await UserModel.findOne({ identitySubject: input.identitySubject }).lean();
    if (existing) {
      return existing;
    }

    const created = await UserModel.create({
      _id: createId('usr'),
      identitySubject: input.identitySubject,
      displayName: input.displayName,
      email: input.email ?? null,
      isDevUser: input.isDevUser,
    });
    return created.toObject();
  }

  async findOrCreateWorkspaceBySlug(input: {
    slug: string;
    name: string;
  }): Promise<WorkspaceDoc> {
    const existing = await WorkspaceModel.findOne({ slug: input.slug }).lean();
    if (existing) {
      return existing;
    }

    const created = await WorkspaceModel.create({
      _id: createId('ws'),
      slug: input.slug,
      name: input.name,
    });
    return created.toObject();
  }

  async createWorkspace(input: { name: string; slug?: string | null }): Promise<WorkspaceDoc> {
    const created = await WorkspaceModel.create({
      _id: createId('ws'),
      name: input.name,
      ...(input.slug ? { slug: input.slug } : {}),
    });
    return created.toObject();
  }

  async ensureMembership(input: {
    workspaceId: string;
    userId: string;
    role: WorkspaceRole;
  }): Promise<MembershipDoc> {
    const existing = await MembershipModel.findOne({
      workspaceId: input.workspaceId,
      userId: input.userId,
    }).lean();
    if (existing) {
      return existing;
    }

    const created = await MembershipModel.create({
      _id: createId('mem'),
      workspaceId: input.workspaceId,
      userId: input.userId,
      role: input.role,
    });
    return created.toObject();
  }

  async createSession(input: {
    tokenHash: string;
    userId: string;
    workspaceId: string;
    csrfToken: string;
    expiresAt: Date;
  }): Promise<SessionDoc> {
    const created = await SessionModel.create({
      _id: createId('ses'),
      tokenHash: input.tokenHash,
      userId: input.userId,
      workspaceId: input.workspaceId,
      csrfToken: input.csrfToken,
      expiresAt: input.expiresAt,
    });
    return created.toObject();
  }

  async findActiveSessionContext(tokenHash: string): Promise<{
    session: SessionDoc;
    user: UserDoc;
    workspace: WorkspaceDoc;
    membership: MembershipDoc;
  } | null> {
    const session = await SessionModel.findOne({
      tokenHash,
      expiresAt: { $gt: new Date() },
    }).lean();

    if (!session) {
      return null;
    }

    const [user, workspace, membership] = await Promise.all([
      UserModel.findById(session.userId).lean(),
      WorkspaceModel.findById(session.workspaceId).lean(),
      MembershipModel.findOne({
        workspaceId: session.workspaceId,
        userId: session.userId,
      }).lean(),
    ]);

    if (!user || !workspace || !membership) {
      return null;
    }

    return { session, user, workspace, membership };
  }

  async findOrCreateFreshWorkspaceContext(input: {
    identitySubject: string;
    displayName: string;
    email?: string | null;
    freeAnalysisLimit: number;
  }): Promise<{
    user: UserDoc;
    workspace: WorkspaceDoc;
    membership: MembershipDoc;
  }> {
    let user = await UserModel.findOne({ identitySubject: input.identitySubject }).lean();
    if (!user) {
      try {
        const createdUser = await UserModel.create({
          _id: createId('usr'),
          identitySubject: input.identitySubject,
          displayName: input.displayName,
          email: input.email ?? null,
          isDevUser: false,
        });
        user = createdUser.toObject();
      } catch (err) {
        if ((err as { code?: number })?.code === 11000) {
          user = await UserModel.findOne({ identitySubject: input.identitySubject }).lean();
        } else {
          throw err;
        }
      }
    }

    if (!user) {
      throw new Error('Could not resolve user record.');
    }

    // Keep user displayName / email synchronized if Clerk updated them
    const nextDisplay = input.displayName.trim() || user.displayName;
    const nextEmail = input.email !== undefined ? input.email : user.email;
    if (nextDisplay !== user.displayName || nextEmail !== user.email) {
      const updated = await UserModel.findByIdAndUpdate(
        user._id,
        { $set: { displayName: nextDisplay, email: nextEmail } },
        { new: true }
      ).lean();
      if (updated) {
        user = updated;
      }
    }

    let membership: MembershipDoc | null = await MembershipModel.findOne({ userId: user._id })
      .sort({ createdAt: 1 })
      .lean<MembershipDoc>();
    let workspace: WorkspaceDoc | null = membership
      ? await WorkspaceModel.findById(membership.workspaceId).lean<WorkspaceDoc>()
      : null;

    if (!workspace || !membership) {
      const personalSlug = `personal-${user._id}`;
      workspace = await WorkspaceModel.findOne({ slug: personalSlug }).lean<WorkspaceDoc>();
      if (!workspace) {
        try {
          const createdWs = await WorkspaceModel.create({
            _id: createId('ws'),
            name: `${nextDisplay}'s Workspace`,
            slug: personalSlug,
            planTier: 'free',
            analysisLimit: input.freeAnalysisLimit,
            analysesCompleted: 0,
            analysesReserved: 0,
            freeSampleUsed: 0,
            upgradedAt: null,
          });
          workspace = createdWs.toObject();
        } catch (err) {
          if ((err as { code?: number })?.code === 11000) {
            workspace = await WorkspaceModel.findOne({ slug: personalSlug }).lean<WorkspaceDoc>();
          } else {
            throw err;
          }
        }
      }

      if (!workspace) {
        throw new Error('Could not resolve workspace record.');
      }

      membership = await this.ensureMembership({
        workspaceId: workspace._id,
        userId: user._id,
        role: 'owner',
      });
    }

    return { user, workspace, membership };
  }

  async deleteSessionByTokenHash(tokenHash: string): Promise<void> {
    await SessionModel.deleteOne({ tokenHash });
  }
}
