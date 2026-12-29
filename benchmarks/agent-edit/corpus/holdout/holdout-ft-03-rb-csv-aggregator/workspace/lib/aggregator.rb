module CsvAggregator
  def self.sum_by_region_and_tier(csv_text)
    totals = Hash.new(0)
    csv_text.lines[1..].each do |line|
      region, tier, amount = line.split(",")
      totals[region] += amount.to_i
    end
    totals
  end
end
