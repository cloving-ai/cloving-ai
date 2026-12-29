class Money
  attr_reader :cents, :currency

  def initialize(cents, currency = "USD")
    @cents = Integer(cents)
    @currency = currency
  end

  def self.round_half_even(value)
    value.round
  end

  def allocate(weights)
    raise ArgumentError, "weights cannot be empty" if weights.empty?
    total_weight = weights.sum
    raise ArgumentError, "weights sum must be positive" if total_weight <= 0
    weights.map { |w| Money.new((@cents * w) / total_weight, @currency) }
  end

  def format
    sign = @cents < 0 ? "-" : ""
    abs = @cents.abs
    "#{sign}#{@currency} #{abs / 100}.#{Kernel.format('%02d', abs % 100)}"
  end
end
