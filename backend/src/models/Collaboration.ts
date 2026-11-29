import { DataTypes, Model, Optional } from 'sequelize';
import sequelize from '@/config/database';

/**
 * A collaboration is an occasional collection the school makes outside the academic plan (Christmas
 * activities, carnival…): a reason and an amount charged to every student of one or more sections.
 * Each student gets a `Charge` of type 'colaboracion' pointing here, so applying an existing
 * collaboration to another section only reuses this row. A collaboration belongs to ONE school period
 * (it is never inherited by the next one) and runs between `startDate` and `endDate`.
 */
interface CollaborationAttributes {
  id: number;
  schoolPeriodId: number;
  name: string;
  amount: number;       // per student, in `currency`
  currency: string;     // 'VES', 'USD', 'EUR'
  startDate: string;    // YYYY-MM-DD: first day of the collection
  endDate: string;      // YYYY-MM-DD: last day (it is also the due date of every charge)
  description: string | null;
  active: boolean;
  createdByPersonId: number | null;
}

interface CollaborationCreationAttributes
  extends Optional<CollaborationAttributes, 'id' | 'description' | 'active' | 'createdByPersonId'> {}

class Collaboration extends Model<CollaborationAttributes, CollaborationCreationAttributes>
  implements CollaborationAttributes {
  public id!: number;
  public schoolPeriodId!: number;
  public name!: string;
  public amount!: number;
  public currency!: string;
  public startDate!: string;
  public endDate!: string;
  public description!: string | null;
  public active!: boolean;
  public createdByPersonId!: number | null;

  public readonly createdAt!: Date;
  public readonly updatedAt!: Date;
}

Collaboration.init(
  {
    id: { type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true },
    schoolPeriodId: {
      type: DataTypes.INTEGER,
      allowNull: false,
      references: { model: 'school_periods', key: 'id' },
    },
    name: { type: DataTypes.STRING(120), allowNull: false },
    amount: {
      type: DataTypes.DECIMAL(18, 2),
      allowNull: false,
      get() { return Number(this.getDataValue('amount')); },
    },
    currency: { type: DataTypes.STRING(10), allowNull: false, defaultValue: 'VES' },
    startDate: { type: DataTypes.DATEONLY, allowNull: false },
    endDate: { type: DataTypes.DATEONLY, allowNull: false },
    description: { type: DataTypes.TEXT, allowNull: true },
    active: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
    createdByPersonId: { type: DataTypes.INTEGER, allowNull: true },
  },
  {
    sequelize,
    tableName: 'collaborations',
    indexes: [{ fields: ['schoolPeriodId'] }],
  }
);

export default Collaboration;
