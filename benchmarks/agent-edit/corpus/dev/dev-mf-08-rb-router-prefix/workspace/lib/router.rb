require_relative "route"

class Router
  def initialize
    @routes = []
  end

  def add(method, path, &handler)
    @routes << Route.new(method: method, path: path, handler: handler)
  end

  def resolve(method, path)
    @routes.find { |r| r.matches?(method, path) }
  end
end
