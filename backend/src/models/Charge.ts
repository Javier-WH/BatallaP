import { DataTypes, Model, Optional } from 'sequelize';
import sequelize from '@/config/database';

export type ChargeType = 'mensualidad' | 'matricula' | 'gastos_administrativos' | 'item' | 'otro' | 'colaboracion';

/**
 * Occasional collections (Christmas activities, carnival…). They live apart from the student's debt:
 * they are not part of the debt total, discounts, carry-over or document hold, and payments only
 * reach them when the user asks for it.
 */
export const COLLABORATION_TYPE: ChargeType = 'colaboracion';

export type ChargeSource = 'schedule' | 'manual';

export const CHARGE_TYPES: ChargeType[] = [
  'mensualidad', 'matricula', 'gastos_administrativos', 'item', 'otro', 'colaboracion',
];

interface ChargeAttributes {
  id: number;
  inscriptionId: number;        // student in a period
  schoolPeriodId: number;
  feeId: number | null;         // linked Fee (for monthly fees, etc.)
  sellableItemId: number | null; // linked SellableItem
  type: ChargeType;
  month: string | null;         // 'Sep', 'Oct', ... (null = one-time charge)
  description: string;
  amount: number;               // total owed in original currency (unit price × quantity)
  currency: string;             // 'USD', 'EUR', 'VES'
  amountVES: number | null;     // amount in VES (for comparison)
  quantity: number;             // units bought (items); deliveries are tracked per unit
  dueDate: Date | null;         // when the charge is due
  active: boolean;
  source: ChargeSource;         // 'schedule' = generated from costs/plan, 'manual' = created by hand
  scheduleKey: string | null;   // identity of a scheduled charge within an inscription (idempotency)
  clientRequestId: string | null; // idempotency key of the form submission (manual debts)
  collaborationId: number | null; // the collaboration this charge belongs to (type 'colaboracion')
}

interface ChargeCreationAttributes
  extends Optional<ChargeAttributes, 'id' | 'feeId' | 'sellableItemId' | 'month' | 'amountVES' | 'dueDate' | 'active' | 'source' | 'scheduleKey' | 'quantity' | 'clientRequestId' | 'collaborationId'> {}

class Charge extends Model<ChargeAttributes, ChargeCreationAttributes>
  implements ChargeAttributes {
  public id!: number;
  public inscriptionId!: number;
  public schoolPeriodId!: number;
  public feeId!: number | null;
  public sellableItemId!: number | null;
  public type!: ChargeType;
  public month!: string | null;
  public description!: string;
  public amount!: number;
  public currency!: string;
  public amountVES!: number | null;
  public quantity!: number;
  public dueDate!: Date | null;
  public active!: boolean;
  public source!: ChargeSource;
  public scheduleKey!: string | null;
  public clientRequestId!: string | null;
  public collaborationId!: number | null;

  public readonly createdAt!: Date;
  public readonly updatedAt!: Date;
}

Charge.init(
  {
    id: {
      type: DataTypes.INTEGER,
      autoIncrement: true,
      primaryKey: true,
    },
    inscriptionId: {
      type: DataTypes.INTEGER,
      allowNull: false,
      references: { model: 'inscriptions', key: 'id' },
      onDelete: 'CASCADE',
    },
    schoolPeriodId: {
      type: DataTypes.INTEGER,
      allowNull: false,
      references: { model: 'school_periods', key: 'id' },
    },
    feeId: {
      type: DataTypes.INTEGER,
      allowNull: true,
      references: { model: 'fees', key: 'id' },
    },
    sellableItemId: {
      type: DataTypes.INTEGER,
      allowNull: true,
      references: { model: 'sellable_items', key: 'id' },
    },
    type: {
      type: DataTypes.ENUM(...CHARGE_TYPES),
      allowNull: false,
    },
    month: {
      type: DataTypes.STRING(10),
      allowNull: true,
    },
    description: {
      type: DataTypes.STRING(200),
      allowNull: false,
    },
    amount: {
      type: DataTypes.DECIMAL(18, 2),
      allowNull: false,
    },
    currency: {
      type: DataTypes.STRING(10),
      allowNull: false,
      defaultValue: 'USD',
    },
    amountVES: {
      type: DataTypes.DECIMAL(18, 2),
      allowNull: true,
    },
    quantity: {
      type: DataTypes.INTEGER,
      allowNull: false,
      defaultValue: 1,
    },
    dueDate: {
      type: DataTypes.DATE,
      allowNull: true,
    },
    active: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: true,
    },
    source: {
      type: DataTypes.ENUM('schedule', 'manual'),
      allowNull: false,
      defaultValue: 'manual',
    },
    scheduleKey: {
      type: DataTypes.STRING(60),
      allowNull: true,
    },
    clientRequestId: {
      type: DataTypes.STRING(64),
      allowNull: true,
      unique: true,
    },
    collaborationId: {
      type: DataTypes.INTEGER,
      allowNull: true,
      references: { model: 'collaborations', key: 'id' },
    },
  },
  {
    sequelize,
    tableName: 'charges',
    indexes: [
      { fields: ['inscriptionId'] },
      { fields: ['schoolPeriodId'] },
      { fields: ['month'] },
      { fields: ['type'] },
      { unique: true, fields: ['inscriptionId', 'scheduleKey'], name: 'uq_charges_inscription_schedule_key' },
    ],
  }
);

export default Charge;
