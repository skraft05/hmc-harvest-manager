import { bindRoute } from '../server.mjs'

const route = bindRoute('/api/report-address')

export default route
export { route as GET, route as OPTIONS }
