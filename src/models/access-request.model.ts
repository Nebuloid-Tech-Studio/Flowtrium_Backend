import {
  Table,
  Column,
  Model,
  DataType,
  CreatedAt,
  UpdatedAt,
  ForeignKey,
  BelongsTo,
} from "sequelize-typescript";
import { User } from "./user.model";
import { OrganizationSetting } from "./organization.model";

@Table({
  tableName: "access_requests",
  timestamps: true,
})
export class AccessRequest extends Model {
  @Column({
    type: DataType.INTEGER,
    primaryKey: true,
    autoIncrement: true,
  })
  id!: number;

  @Column({
    type: DataType.STRING(100),
    allowNull: false,
  })
  firstName!: string;

  @Column({
    type: DataType.STRING(100),
    allowNull: false,
  })
  lastName!: string;

  @Column({
    type: DataType.STRING(20),
    allowNull: false,
    unique: true,
  })
  phoneNumber!: string;

  @Column({
    type: DataType.STRING(255),
    allowNull: false,
    unique: true,
  })
  email!: string;

  @Column({
    type: DataType.STRING(255),
    allowNull: true,
  })
  password!: string | null;

  @Column({
    type: DataType.ENUM("Owner", "Manager", "Employee"),
    allowNull: false,
  })
  requestedRole!: string;

  @Column({
    type: DataType.STRING(255),
    allowNull: true,
  })
  companyName!: string | null;

  @Column({
    type: DataType.ENUM("PENDING", "APPROVED", "REJECTED"),
    allowNull: false,
    defaultValue: "PENDING",
  })
  status!: string;

  @ForeignKey(() => OrganizationSetting)
  @Column({
    type: DataType.UUID,
    allowNull: true,
  })
  organizationId!: string | null;

  @ForeignKey(() => User)
  @Column({
    type: DataType.INTEGER,
    allowNull: true,
  })
  approvedBy!: number | null;

  @Column({
    type: DataType.DATE,
    allowNull: true,
  })
  approvedAt!: Date | null;

  @Column({
    type: DataType.TEXT,
    allowNull: true,
  })
  rejectionReason!: string | null;

  @BelongsTo(() => OrganizationSetting)
  organization!: OrganizationSetting;

  @BelongsTo(() => User, "approvedBy")
  approver!: User | null;

  @CreatedAt
  createdAt!: Date;

  @UpdatedAt
  updatedAt!: Date;
}
