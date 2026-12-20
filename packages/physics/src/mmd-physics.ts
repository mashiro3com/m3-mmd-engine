import { qConj, qFromAxisAngle, qMul, qRotate } from "@mmdengine/core";
import type { MmdSkeleton, PmxModel, PmxRigidBody } from "@mmdengine/mmd";
import initJolt from "jolt-physics";

type JoltModule = Awaited<ReturnType<typeof initJolt>>;

export interface MmdPhysicsOptions {
  /** 重力(モデル空間の単位/秒²)。MMD の既定は 9.8 × 10。 */
  gravity?: number;
  /** 固定ステップ(秒) */
  fixedStep?: number;
  /** 1 回の update で進める最大ステップ数 */
  maxSteps?: number;
  /** 地面(y=0 の平面)との衝突 */
  ground?: boolean;
}

interface BodyInfo {
  rb: PmxRigidBody;
  index: number;
  body: any;
  bone: number;
  dynamic: boolean;
  /** 実効モード(ジョイントの親子関係で physicsBone → physics に変わることがある) */
  mode: PmxRigidBody["mode"];
  /** ボーン → 剛体のオフセット(ボーン空間) */
  offT: [number, number, number];
  offR: [number, number, number, number];
}

const _q = new Float32Array(4);
const _q2 = new Float32Array(4);
const _v = new Float32Array(3);

/** PMX のオイラー(Y→X→Z 順 = D3DXMatrixRotationYawPitchRoll)をクォータニオンにする。 */
function eulerYXZ(out: Float32Array, x: number, y: number, z: number): void {
  const qy = new Float32Array(4), qx = new Float32Array(4), qz = new Float32Array(4);
  qFromAxisAngle(qy, 0, 0, 1, 0, y);
  qFromAxisAngle(qx, 0, 1, 0, 0, x);
  qFromAxisAngle(qz, 0, 0, 0, 1, z);
  qMul(out, 0, qy, 0, qx, 0);
  qMul(out, 0, out, 0, qz, 0);
}

/**
 * Bullet の減衰率 d(1 秒で速度が (1-d) 倍になる)を Jolt の減衰係数 c(v *= 1/(1+c·dt))に換算する。
 * 注意: PMX の 0.999 は float32 で 0.99900001… になるので、閾値は 1 に近い側(0.99999)で丸める。
 */
export function dampingToJolt(d: number): number {
  const clamped = Math.min(Math.max(d, 0), 0.99999);
  return clamped === 0 ? 0 : -Math.log(1 - clamped);
}

/**
 * PMX の衝突判定。マスクは「衝突する相手のグループ」のビット(立っている相手と衝突)で、
 * Bullet と同じく双方向の AND。マスクが 0 の剛体は何とも衝突しない。
 */
export function rigidBodiesCollide(
  a: { group: number; nonCollisionMask: number },
  b: { group: number; nonCollisionMask: number },
): boolean {
  return (a.nonCollisionMask & (1 << b.group)) !== 0 && (b.nonCollisionMask & (1 << a.group)) !== 0;
}

/**
 * MMD の剛体/ジョイントを Jolt に載せて動かす。
 * 手順(毎フレーム): skeleton.evaluateAnimation → update() → skeleton.finalize()
 */
export class MmdPhysics {
  private bodies: BodyInfo[] = [];
  private lastFrame = Number.NaN;
  private readonly opts: Required<MmdPhysicsOptions>;
  private readonly rv: any;
  private readonly qt: any;
  private readonly zero: any;

  private constructor(
    private readonly J: JoltModule,
    private readonly jolt: any,
    private readonly system: any,
    private readonly bi: any,
    private readonly model: PmxModel,
    private readonly skeleton: MmdSkeleton,
    opts: Required<MmdPhysicsOptions>,
  ) {
    this.opts = opts;
    this.rv = new J.RVec3(0, 0, 0);
    this.qt = new J.Quat(0, 0, 0, 1);
    this.zero = new J.Vec3(0, 0, 0);
  }

  static async create(
    model: PmxModel,
    skeleton: MmdSkeleton,
    options: MmdPhysicsOptions = {},
  ): Promise<MmdPhysics> {
    const opts = { gravity: 98, fixedStep: 1 / 120, maxSteps: 8, ground: true, ...options };
    const J = await initJolt();
    const NON_MOVING = 0, MOVING = 1;

    const objectFilter = new J.ObjectLayerPairFilterTable(2);
    objectFilter.EnableCollision(NON_MOVING, MOVING);
    objectFilter.EnableCollision(MOVING, MOVING);
    const bpNonMoving = new J.BroadPhaseLayer(0);
    const bpMoving = new J.BroadPhaseLayer(1);
    const bpInterface = new J.BroadPhaseLayerInterfaceTable(2, 2);
    bpInterface.MapObjectToBroadPhaseLayer(NON_MOVING, bpNonMoving);
    bpInterface.MapObjectToBroadPhaseLayer(MOVING, bpMoving);
    const settings = new J.JoltSettings();
    settings.mObjectLayerPairFilter = objectFilter;
    settings.mBroadPhaseLayerInterface = bpInterface;
    settings.mObjectVsBroadPhaseLayerFilter = new J.ObjectVsBroadPhaseLayerFilterTable(bpInterface, 2, objectFilter, 2);
    const jolt = new J.JoltInterface(settings);
    J.destroy(settings);
    const system = jolt.GetPhysicsSystem();
    system.SetGravity(new J.Vec3(0, -opts.gravity, 0));
    const bi = system.GetBodyInterface();

    const self = new MmdPhysics(J, jolt, system, bi, model, skeleton, opts);
    self.build(NON_MOVING, MOVING);
    return self;
  }

  get bodyCount(): number {
    return this.bodies.length;
  }
  get dynamicCount(): number {
    return this.bodies.filter((b) => b.dynamic).length;
  }

  private build(NON_MOVING: number, MOVING: number): void {
    const { J, bi, system, model, skeleton } = this;
    const rbs = model.rigidBodies;
    const groupFilter = new J.GroupFilterTable(rbs.length + 1);
    const GROUND = rbs.length; // 地面は添字 N の擬似剛体(group 0, mask 0xFFFF)
    // PMX の「マスク」は衝突相手のグループのビット(立っている相手と衝突)。Bullet と同じく双方向の AND。
    const groupOf = (i: number) => (i === GROUND ? 0 : rbs[i]!.group);
    const maskOf = (i: number) => (i === GROUND ? 0xffff : rbs[i]!.nonCollisionMask);
    const zeroVolume = (rb: PmxRigidBody) =>
      rb.shape === "sphere" ? rb.size[0] === 0 : rb.shape === "box" ? rb.size[0] === 0 || rb.size[1] === 0 || rb.size[2] === 0 : rb.size[0] === 0 || rb.size[1] === 0;
    const noContact = (i: number) => i !== GROUND && (rbs[i]!.nonCollisionMask === 0 || zeroVolume(rbs[i]!));
    for (let a = 0; a <= rbs.length; a++) {
      for (let b = a + 1; b <= rbs.length; b++) {
        if (a === GROUND && !this.opts.ground) continue;
        const collide =
          !noContact(a) && !noContact(b) &&
          rigidBodiesCollide({ group: groupOf(a), nonCollisionMask: maskOf(a) }, { group: groupOf(b), nonCollisionMask: maskOf(b) });
        if (!collide) groupFilter.DisableCollision(a, b);
      }
    }
    // ジョイントで繋がった剛体どうしは衝突させない(MMD/Bullet の既定: addConstraint(joint, true))
    for (const j of model.joints) {
      if (j.rigidBodyA >= 0 && j.rigidBodyB >= 0) groupFilter.DisableCollision(j.rigidBodyA, j.rigidBodyB);
    }

    if (this.opts.ground) {
      const shape = new J.BoxShape(new J.Vec3(500, 5, 500), 0.05);
      const cs = new J.BodyCreationSettings(shape, new J.RVec3(0, -5, 0), new J.Quat(0, 0, 0, 1), J.EMotionType_Static, NON_MOVING);
      cs.mFriction = 0; // 地面は摩擦 0(スカートが地面で止まらないように)
      const g = new J.CollisionGroup(groupFilter, 0, GROUND);
      cs.mCollisionGroup = g;
      const body = bi.CreateBody(cs);
      bi.AddBody(body.GetID(), J.EActivation_DontActivate);
      J.destroy(cs);
    }

    rbs.forEach((rb, i) => {
      const shape = this.makeShape(rb);
      eulerYXZ(_q, rb.rotation[0], rb.rotation[1], rb.rotation[2]);
      const wantsDynamic = rb.mode !== "follow" && rb.mass > 0;
      const cs = new J.BodyCreationSettings(
        shape,
        new J.RVec3(rb.position[0], rb.position[1], rb.position[2]),
        new J.Quat(_q[0]!, _q[1]!, _q[2]!, _q[3]!),
        wantsDynamic ? J.EMotionType_Dynamic : J.EMotionType_Kinematic,
        MOVING,
      );
      cs.mFriction = rb.friction;
      cs.mRestitution = rb.restitution;
      // Bullet の減衰 d (v *= (1-d)^dt) を Jolt の c (v *= 1/(1+c·dt)) へ換算
      const damp = (d: number) => dampingToJolt(d);
      cs.mLinearDamping = damp(rb.linearDamping);
      cs.mAngularDamping = damp(rb.angularDamping);
      cs.mAllowSleeping = false;
      if (wantsDynamic) {
        cs.mOverrideMassProperties = J.EOverrideMassProperties_CalculateInertia;
        cs.mMassPropertiesOverride.mMass = rb.mass;
      }
      cs.mCollisionGroup = new J.CollisionGroup(groupFilter, 0, i);
      const body = bi.CreateBody(cs);
      bi.AddBody(body.GetID(), J.EActivation_Activate);
      J.destroy(cs);

      // ボーン空間のオフセット: 初期姿勢ではボーンは回転なし・位置 = bone.position
      const bone = rb.boneIndex;
      const bp = bone >= 0 ? model.bones[bone]!.position : [0, 0, 0];
      this.bodies.push({
        rb, index: i, body, bone, dynamic: wantsDynamic, mode: rb.mode,
        offT: [rb.position[0] - bp[0]!, rb.position[1] - bp[1]!, rb.position[2] - bp[2]!],
        offR: [_q[0]!, _q[1]!, _q[2]!, _q[3]!],
      });
    });

    for (const j of model.joints) this.makeJoint(j);
    // 親ボーンの剛体が物理(follow 以外)で、子が「物理+ボーン位置合わせ」なら、子は完全な物理にする
    for (const j of model.joints) {
      const A = this.bodies[j.rigidBodyA], B = this.bodies[j.rigidBodyB];
      if (!A || !B) continue;
      const parentOf = (i: BodyInfo) => (i.bone >= 0 ? model.bones[i.bone]!.parentIndex : -2);
      if (A.mode !== "follow" && B.mode === "physicsBone" && parentOf(B) === A.bone) B.mode = "physics";
      else if (B.mode !== "follow" && A.mode === "physicsBone" && parentOf(A) === B.bone) A.mode = "physics";
    }
    void system;
    void skeleton;
  }

  private makeShape(rb: PmxRigidBody): any {
    const { J } = this;
    const [sx, sy, sz] = rb.size;
    if (rb.shape === "sphere") return new J.SphereShape(Math.max(0.01, sx));
    if (rb.shape === "box") {
      const h = [Math.max(0.01, sx), Math.max(0.01, sy), Math.max(0.01, sz)];
      const cr = Math.min(0.05, Math.min(...h) * 0.9);
      return new J.BoxShape(new J.Vec3(h[0]!, h[1]!, h[2]!), cr);
    }
    return new J.CapsuleShape(Math.max(0.005, sy * 0.5), Math.max(0.01, sx));
  }

  private makeJoint(j: PmxModel["joints"][number]): void {
    const { J, system } = this;
    const A = this.bodies[j.rigidBodyA], B = this.bodies[j.rigidBodyB];
    if (!A || !B) return;
    // 剛体は Jolt 上では「質量中心 = 形状原点」。ワールド空間で拘束フレームを与える
    eulerYXZ(_q, j.rotation[0], j.rotation[1], j.rotation[2]);
    qRotate(_v, 0, _q, 0, 1, 0, 0);
    const ax = new J.Vec3(_v[0]!, _v[1]!, _v[2]!);
    qRotate(_v, 0, _q, 0, 0, 1, 0);
    const ay = new J.Vec3(_v[0]!, _v[1]!, _v[2]!);

    const cs = new J.SixDOFConstraintSettings();
    cs.mSpace = J.EConstraintSpace_WorldSpace;
    cs.mPosition1 = new J.RVec3(j.position[0], j.position[1], j.position[2]);
    cs.mPosition2 = new J.RVec3(j.position[0], j.position[1], j.position[2]);
    cs.mAxisX1 = ax; cs.mAxisY1 = ay; cs.mAxisX2 = ax; cs.mAxisY2 = ay;
    cs.mSwingType = J.ESwingType_Pyramid;

    const axes = [
      J.SixDOFConstraintSettings_EAxis_TranslationX, J.SixDOFConstraintSettings_EAxis_TranslationY,
      J.SixDOFConstraintSettings_EAxis_TranslationZ, J.SixDOFConstraintSettings_EAxis_RotationX,
      J.SixDOFConstraintSettings_EAxis_RotationY, J.SixDOFConstraintSettings_EAxis_RotationZ,
    ];
    const mins = [...j.positionMin, ...j.rotationMin];
    const maxs = [...j.positionMax, ...j.rotationMax];
    for (let k = 0; k < 6; k++) {
      let lo = mins[k]!, hi = maxs[k]!;
      if (lo > hi) cs.MakeFreeAxis(axes[k]!); // Bullet: lower > upper は自由
      else if (lo === hi && lo === 0) cs.MakeFixedAxis(axes[k]!);
      else {
        if (k >= 4) {
          // Jolt のスイング制限は対称。Y/Z は絶対値の大きい方で対称化
          const m = Math.max(Math.abs(lo), Math.abs(hi));
          lo = -m; hi = m;
        }
        if (k === 3) { lo = Math.max(lo, -Math.PI); hi = Math.min(hi, Math.PI); }
        if (lo === hi) cs.MakeFixedAxis(axes[k]!);
        else cs.SetLimitedAxis(axes[k]!, lo, hi);
      }
    }

    const c = J.castObject(cs.Create(A.body, B.body), J.SixDOFConstraint) as any;
    J.destroy(cs);
    const stiff = [...j.springPosition, ...j.springRotation];
    for (let k = 0; k < 6; k++) {
      if (stiff[k]! === 0) continue;
      c.SetMotorState(axes[k]!, J.EMotorState_Position);
      const sp = c.GetMotorSettings(axes[k]!).mSpringSettings;
      sp.mMode = J.ESpringMode_StiffnessAndDamping;
      sp.mStiffness = stiff[k]!;
      sp.mDamping = 0;
    }
    system.AddConstraint(c);
  }

  private setBodyPose(info: BodyInfo, t: ArrayLike<number>, q: ArrayLike<number>, activate = true): void {
    this.rv.Set(t[0]!, t[1]!, t[2]!);
    this.qt.Set(q[0]!, q[1]!, q[2]!, q[3]!);
    this.bi.SetPositionAndRotation(info.body.GetID(), this.rv, this.qt, activate ? this.J.EActivation_Activate : this.J.EActivation_DontActivate);
  }

  /** ボーンのグローバル姿勢から剛体のワールド姿勢を求める。 */
  private bodyPoseFromBone(info: BodyInfo, outT: Float32Array, outQ: Float32Array): void {
    const { skeleton } = this;
    if (info.bone < 0) {
      outT.set(info.rb.position);
      eulerYXZ(outQ, info.rb.rotation[0], info.rb.rotation[1], info.rb.rotation[2]);
      return;
    }
    const gt = skeleton.boneGlobalT, gr = skeleton.boneGlobalR, b = info.bone;
    qRotate(outT, 0, gr, b * 4, info.offT[0], info.offT[1], info.offT[2]);
    outT[0] = outT[0]! + gt[b * 3]!; outT[1] = outT[1]! + gt[b * 3 + 1]!; outT[2] = outT[2]! + gt[b * 3 + 2]!;
    qMul(outQ, 0, gr, b * 4, info.offR, 0);
  }

  /** 全ての動的剛体をボーン姿勢へ移し、速度をゼロにする(シーク・先頭ループ時)。 */
  reset(): void {
    const t = new Float32Array(3), q = new Float32Array(4);
    for (const info of this.bodies) {
      this.bodyPoseFromBone(info, t, q);
      this.setBodyPose(info, t, q);
      this.bi.SetLinearAndAngularVelocity(info.body.GetID(), this.zero, this.zero);
    }
  }

  /**
   * 物理を進めてボーンに反映する。skeleton.evaluateAnimation(frame) の後、skeleton.finalize() の前に呼ぶ。
   */
  update(frame: number): void {
    const { J, bi, skeleton, opts } = this;
    const dFrames = frame - this.lastFrame;
    const first = Number.isNaN(this.lastFrame);
    this.lastFrame = frame;
    if (first || dFrames < 0 || dFrames > 30) {
      this.reset();
      this.applyToSkeleton();
      return;
    }
    const dt = Math.min(dFrames / 30, 0.1);
    if (dt <= 0) { this.applyToSkeleton(); return; }

    const t = new Float32Array(3), q = new Float32Array(4);
    // キネマティック(ボーン追従)をアニメ姿勢へ。mode 2 は位置だけボーンに合わせる
    for (const info of this.bodies) {
      if (info.dynamic) continue;
      this.bodyPoseFromBone(info, t, q);
      this.rv.Set(t[0]!, t[1]!, t[2]!);
      this.qt.Set(q[0]!, q[1]!, q[2]!, q[3]!);
      bi.MoveKinematic(info.body.GetID(), this.rv, this.qt, dt);
    }
    const steps = Math.min(opts.maxSteps, Math.max(1, Math.ceil(dt / opts.fixedStep)));
    const h = dt / steps;
    for (let s = 0; s < steps; s++) this.jolt.Step(h, 1);

    this.applyToSkeleton();
    void skeleton;
    void J;
  }

  private applyToSkeleton(): void {
    const { skeleton } = this;
    for (const info of this.bodies) {
      if (!info.dynamic || info.bone < 0) continue;
      const p = info.body.GetPosition(), r = info.body.GetRotation();
      // R_bone = R_body * conj(offR),  T_bone = P_body - R_bone * offT
      _q[0] = r.GetX(); _q[1] = r.GetY(); _q[2] = r.GetZ(); _q[3] = r.GetW();
      qConj(_q2, 0, info.offR, 0);
      qMul(_q2, 0, _q, 0, _q2, 0);
      qRotate(_v, 0, _q2, 0, info.offT[0], info.offT[1], info.offT[2]);
      let tx = p.GetX() - _v[0]!, ty = p.GetY() - _v[1]!, tz = p.GetZ() - _v[2]!;
      if (info.mode === "physicsBone") {
        tx = skeleton.boneGlobalT[info.bone * 3]!; ty = skeleton.boneGlobalT[info.bone * 3 + 1]!; tz = skeleton.boneGlobalT[info.bone * 3 + 2]!;
      }
      skeleton.setBoneGlobal(info.bone, tx, ty, tz, _q2[0]!, _q2[1]!, _q2[2]!, _q2[3]!);
    }
  }

  dispose(): void {
    this.J.destroy(this.jolt);
    this.bodies = [];
  }
}
