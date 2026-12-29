class LineItem
  attr_reader :sku, :unit_cents, :quantity

  def initialize(sku:, unit_cents:, quantity:)
    @sku = sku
    @unit_cents = unit_cents
    @quantity = quantity
  end

  def subtotal_cents
    @unit_cents * @quantity
  end
end
